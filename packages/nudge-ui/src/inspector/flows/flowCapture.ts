import { useEffect } from "react";
import { flowRecipeHash, flowScenarioName, parseFlowSnapshotMetadata, type FlowSnapshotMetadata } from "../../transport/flows.ts";
import { NUDGE_UI_FLOW_SNAPSHOTS_PATH } from "../../transport/routes.ts";
import { getActivePage, getCanvasCards, getFocusedCardId, getSelectedCardId, getVisibleBoardViewport, subscribeCanvasCards } from "../canvas/canvasStore.ts";
import { MAIN_PAGE } from "../canvas/canvasPages.ts";
import { flowRouteUrl, flowStateOf, type FlowStateBinding } from "../canvas/frameContent.ts";
import { cardScreenDistance } from "../canvas/layout.ts";
import { CANVAS_RENDERER_ATTR } from "../canvas/roleDetection.ts";
import { getBoardCamera, getCanvasPresentation, subscribeCanvasView } from "../canvas/viewStore.ts";
import { canWriteWorkspace } from "../canvas/workspaceLease.ts";
import { captureHtmlIteration } from "../iterations/capture.ts";
import {
  getFlowsSnapshot,
  markFlowStateReplaying,
  reachFlowState,
  recordFlowReplay,
  recordFlowSnapshot,
  statusKey,
  subscribeFlows,
} from "./flowsStore.ts";
import { waitForAppReady } from "./replay.ts";

type FlowsState = Pick<ReturnType<typeof getFlowsSnapshot>, "snapshots" | "sourceRevision" | "sourceChangedAt" | "liveCardId">;
import { createVisibleDeadline } from "./visibleDeadline.ts";

export type SnapshotStaleness = "missing" | "recipe" | "source" | null;

export function flowRecipeOf(binding: FlowStateBinding): string {
  return flowRecipeHash(binding);
}

export function snapshotStaleness(
  binding: FlowStateBinding,
  stored: FlowSnapshotMetadata | undefined,
  sourceRevision: string | undefined,
): SnapshotStaleness {
  if (!stored) return "missing";
  if (stored.recipe !== flowRecipeOf(binding)) return "recipe";
  if (sourceRevision !== undefined && stored.sourceRevision !== sourceRevision) return "source";
  return null;
}

export const SOURCE_QUIET_MS = 4000;

export interface CaptureCandidate {
  readonly key: string;
  readonly cardId: string;
  readonly binding: FlowStateBinding;
  readonly size: { readonly width: number; readonly height: number };
  readonly reason: Exclude<SnapshotStaleness, null> | "refresh";
  readonly priority: number;
}

export function pickNextCapture(candidates: readonly CaptureCandidate[]): CaptureCandidate | null {
  let best: CaptureCandidate | null = null;
  for (const candidate of candidates) if (!best || candidate.priority < best.priority) best = candidate;
  return best;
}

export function capturePriority(selected: boolean, live: boolean, distance: number): number {
  if (live) return 3_000_000 + distance;
  if (selected) return 0;
  return distance === 0 ? 1 : 1_000_000 + distance;
}

export interface CaptureRunner {
  kick(): void;
  isRunning(): boolean;
}

export function createCaptureRunner(
  next: () => CaptureCandidate | null,
  run: (candidate: CaptureCandidate) => Promise<void>,
): CaptureRunner {
  let running = false;
  const kick = (): void => {
    if (running) return;
    const candidate = next();
    if (!candidate) return;
    running = true;
    void run(candidate).catch(() => undefined).finally(() => {
      running = false;
      kick();
    });
  };
  return { kick, isRunning: () => running };
}

const FRAME_LOAD_MS = 45_000;
const SETTLE_MS = 3000;

function waitForFrameLoad(iframe: HTMLIFrameElement): Promise<boolean> {
  return new Promise((resolve) => {
    const deadline = createVisibleDeadline(document, FRAME_LOAD_MS);
    const timer = window.setInterval(() => {
      if (!deadline.expired()) return;
      finish(false);
    }, 500);
    const onLoad = (): void => {
      if (iframe.contentDocument?.URL === "about:blank") return;
      finish(true);
    };
    function finish(loaded: boolean): void {
      window.clearInterval(timer);
      iframe.removeEventListener("load", onLoad);
      resolve(loaded);
    }
    iframe.addEventListener("load", onLoad);
  });
}

async function storeSnapshot(binding: FlowStateBinding, html: string, recipe: string, sourceRevision: string, ok: boolean, size: CaptureCandidate["size"]): Promise<FlowSnapshotMetadata> {
  const response = await fetch(`${NUDGE_UI_FLOW_SNAPSHOTS_PATH}/${binding.flowId}/${binding.stateId}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ html, recipe, sourceRevision, ok, viewport: size }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error((await response.text()) || "The snapshot could not be saved.");
  const metadata = parseFlowSnapshotMetadata(await response.json());
  if (!metadata) throw new Error("The host answered with invalid snapshot metadata.");
  return metadata;
}

/** Loads one state in a hidden, unregistered frame so pending draft edits are never baked into the capture. */
export async function captureFlowState(candidate: CaptureCandidate, sourceRevision: string): Promise<void> {
  const { binding, size } = candidate;
  const recipe = flowRecipeOf(binding);
  const iframe = document.createElement("iframe");
  iframe.name = flowScenarioName(binding.scenario);
  iframe.setAttribute(CANVAS_RENDERER_ATTR, "");
  iframe.setAttribute("data-nudge-flow-capture", candidate.key);
  iframe.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms");
  iframe.setAttribute("aria-hidden", "true");
  iframe.tabIndex = -1;
  // On screen but invisible: browsers may stop rendering a frame placed off screen.
  Object.assign(iframe.style, {
    position: "fixed", left: "0", top: "0", width: `${size.width}px`, height: `${size.height}px`,
    opacity: "0", pointerEvents: "none", zIndex: "-1", border: "0",
  });
  iframe.src = flowRouteUrl(binding);
  markFlowStateReplaying(candidate.key, true);
  try {
    const loaded = waitForFrameLoad(iframe);
    document.body.append(iframe);
    const win = (await loaded) ? iframe.contentWindow : null;
    if (!win) {
      await recordFlowReplay(binding, null, { ok: false, durationMs: FRAME_LOAD_MS, message: `The page did not finish loading within ${FRAME_LOAD_MS / 1000} s.` });
      throw new Error("not loaded");
    }
    const result = await reachFlowState(win, binding, { focus: false });
    await recordFlowReplay(binding, win, result);
    if (result.ok) await waitForAppReady(win, 300, SETTLE_MS);
    const html = await captureHtmlIteration(iframe, { inlineAssets: false, keepManagedStyles: false });
    recordFlowSnapshot(await storeSnapshot(binding, html, recipe, sourceRevision, result.ok, size));
  } finally {
    iframe.remove();
    markFlowStateReplaying(candidate.key, false);
  }
}

const failedCaptures = new Map<string, string>();
const refreshRequests = new Set<string>();

function attemptKey(binding: FlowStateBinding, sourceRevision: string | undefined): string {
  return `${flowRecipeOf(binding)}\u0000${sourceRevision ?? ""}`;
}

export function refreshFlowSnapshots(flowId: string, stateId?: string): void {
  for (const card of getCanvasCards()) {
    const binding = flowStateOf(card.content);
    if (!binding || binding.flowId !== flowId || (stateId && binding.stateId !== stateId)) continue;
    const key = statusKey(binding.flowId, binding.stateId);
    refreshRequests.add(key);
    failedCaptures.delete(key);
  }
  scheduler?.runner.kick();
}

/** Every capture loads the app, so the flows that nobody looks at wait. All states of one that is in view are taken. */
function flowsInView(): ReadonlySet<string> {
  const active = getSelectedCardId() ?? getFocusedCardId();
  const camera = getBoardCamera();
  const viewport = getVisibleBoardViewport();
  const onBoard = getCanvasPresentation() === "canvas" && getActivePage() === MAIN_PAGE;
  return new Set(getCanvasCards()
    .filter((card) => card.id === active || (onBoard && cardScreenDistance(card, camera, viewport) === 0))
    .flatMap((card) => flowStateOf(card.content)?.flowId ?? []));
}

export function captureCandidates(flows: FlowsState = getFlowsSnapshot(), now = Date.now()): CaptureCandidate[] {
  const selected = getSelectedCardId();
  const camera = getBoardCamera();
  const viewport = getVisibleBoardViewport();
  const quiet = now - flows.sourceChangedAt >= SOURCE_QUIET_MS;
  const candidates = new Map<string, CaptureCandidate>();
  const inView = flowsInView();
  for (const card of getCanvasCards()) {
    const binding = flowStateOf(card.content);
    if (!binding) continue;
    const key = statusKey(binding.flowId, binding.stateId);
    const stored = flows.snapshots.find((item) => item.flowId === binding.flowId && item.stateId === binding.stateId);
    const refresh = refreshRequests.has(key);
    if (!refresh && !inView.has(binding.flowId)) continue;
    const staleness = snapshotStaleness(binding, stored, flows.sourceRevision);
    if (!refresh && staleness === null) continue;
    if (!refresh && staleness === "source" && !quiet) continue;
    if (!refresh && failedCaptures.get(key) === attemptKey(binding, flows.sourceRevision)) continue;
    const priority = capturePriority(card.id === selected, card.id === flows.liveCardId, cardScreenDistance(card, camera, viewport));
    const existing = candidates.get(key);
    if (existing && existing.priority <= priority) continue;
    candidates.set(key, {
      key, cardId: card.id, binding, size: { width: card.width, height: card.height },
      reason: refresh ? "refresh" : staleness ?? "refresh", priority,
    });
  }
  return [...candidates.values()];
}

interface Scheduler {
  readonly runner: CaptureRunner;
  readonly stop: () => void;
}

let scheduler: Scheduler | null = null;
let schedulerUsers = 0;

function startScheduler(): Scheduler {
  const runner = createCaptureRunner(
    () => (canWriteWorkspace() && getFlowsSnapshot().load === "ready" ? pickNextCapture(captureCandidates()) : null),
    async (candidate) => {
      const sourceRevision = getFlowsSnapshot().sourceRevision ?? "";
      const attempt = attemptKey(candidate.binding, sourceRevision);
      refreshRequests.delete(candidate.key);
      try {
        await captureFlowState(candidate, sourceRevision);
        failedCaptures.delete(candidate.key);
      } catch {
        failedCaptures.set(candidate.key, attempt);
      }
    },
  );
  let frame = 0;
  const kickSoon = (): void => {
    if (frame) return;
    frame = window.requestAnimationFrame(() => { frame = 0; runner.kick(); });
  };
  const unsubscribers = [subscribeCanvasCards(kickSoon), subscribeFlows(kickSoon), subscribeCanvasView(kickSoon)];
  const timer = window.setInterval(() => runner.kick(), 1000);
  runner.kick();
  return {
    runner,
    stop: () => {
      unsubscribers.forEach((unsubscribe) => unsubscribe());
      window.clearInterval(timer);
      if (frame) window.cancelAnimationFrame(frame);
    },
  };
}

export function useFlowCapture(): void {
  useEffect(() => {
    schedulerUsers += 1;
    scheduler ??= startScheduler();
    return () => {
      schedulerUsers -= 1;
      if (schedulerUsers === 0 && scheduler) {
        scheduler.stop();
        scheduler = null;
      }
    };
  }, []);
}
