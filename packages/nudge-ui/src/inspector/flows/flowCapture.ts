import { useEffect } from "react";
import { flowRecipeHash, flowScenarioName, parseFlowSnapshotMetadata, type FlowSnapshotMetadata } from "../../transport/flows.ts";
import { NUDGE_UI_FLOW_SNAPSHOTS_PATH } from "../../transport/routes.ts";
import { getCanvasCards, getSelectedCardId, getVisibleBoardViewport, subscribeCanvasCards, type CanvasCard } from "../canvas/canvasStore.ts";
import { flowRouteUrl, flowStateOf, type FlowStateBinding } from "../canvas/frameContent.ts";
import { CANVAS_RENDERER_ATTR } from "../canvas/roleDetection.ts";
import { getBoardCamera, subscribeCanvasView } from "../canvas/viewStore.ts";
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

/** Why a state's snapshot needs capturing, or null when the stored one is current. */
export type SnapshotStaleness = "missing" | "recipe" | "source" | null;

export function flowRecipeOf(binding: FlowStateBinding): string {
  return flowRecipeHash(binding);
}

/** A snapshot is out of date when its recipe changed, or when application source changed since it was taken. */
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

/** Source saves come in bursts; a capture waits for this long without another before it reflects them. */
export const SOURCE_QUIET_MS = 4000;

export interface CaptureCandidate {
  readonly key: string;
  readonly cardId: string;
  readonly binding: FlowStateBinding;
  readonly size: { readonly width: number; readonly height: number };
  readonly reason: Exclude<SnapshotStaleness, null> | "refresh";
  /** Lower runs first. */
  readonly priority: number;
}

/** The next capture to run: the selected frame, then frames on screen nearest first, then the rest. */
export function pickNextCapture(candidates: readonly CaptureCandidate[]): CaptureCandidate | null {
  let best: CaptureCandidate | null = null;
  for (const candidate of candidates) if (!best || candidate.priority < best.priority) best = candidate;
  return best;
}

/** How far a frame sits outside the visible board, in screen pixels; 0 when any of it is on screen. */
export function cardScreenDistance(
  card: Pick<CanvasCard, "x" | "y" | "width" | "height">,
  camera: { readonly x: number; readonly y: number; readonly zoom: number },
  viewport: { readonly width: number; readonly height: number },
): number {
  const left = card.x * camera.zoom + camera.x;
  const top = card.y * camera.zoom + camera.y;
  const right = left + card.width * camera.zoom;
  const bottom = top + card.height * camera.zoom;
  const dx = right < 0 ? -right : left > viewport.width ? left - viewport.width : 0;
  const dy = bottom < 0 ? -bottom : top > viewport.height ? top - viewport.height : 0;
  return Math.hypot(dx, dy);
}

/** Priority bands: the selected frame, frames on screen, frames off screen, and the live frame, which needs no picture yet. */
export function capturePriority(selected: boolean, live: boolean, distance: number): number {
  if (live) return 3_000_000 + distance;
  if (selected) return 0;
  return distance === 0 ? 1 : 1_000_000 + distance;
}

export interface CaptureRunner {
  /** Looks for work; starts the next capture unless one is running. */
  kick(): void;
  isRunning(): boolean;
}

/** Runs captures one at a time: each finished capture looks for the next, so priorities are read fresh every time. */
export function createCaptureRunner(
  next: () => CaptureCandidate | null,
  run: (candidate: CaptureCandidate) => Promise<void>,
): CaptureRunner {
  let running = false;
  const kick = (): void => {
    // A running capture looks for the next one when it ends, so a kick now has nothing to add.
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

/** The most a capture frame may take to load, in visible time, before the state is reported as unreachable. */
const FRAME_LOAD_MS = 45_000;
/** After the last step, how long the page may keep changing before it is captured anyway. */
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

/**
 * Loads one state in a hidden frame of the frame's size, replays its recipe, and stores what the page shows as static
 * HTML. The frame is a Canvas renderer so the application does not hand itself to the editor, but it is never registered
 * as a card: no draft is projected into it, so a capture never bakes in pending edits.
 */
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

/** States whose capture failed, by key, with what they were tried against, so they are not retried until that changes. */
const failedCaptures = new Map<string, string>();
/** States the person asked to capture again, whatever their snapshot says. */
const refreshRequests = new Set<string>();

function attemptKey(binding: FlowStateBinding, sourceRevision: string | undefined): string {
  return `${flowRecipeOf(binding)}\u0000${sourceRevision ?? ""}`;
}

/** Captures the given states again, or every open state of a flow. */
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

/** What every open flow frame needs captured now, in no order. */
export function captureCandidates(flows: FlowsState = getFlowsSnapshot(), now = Date.now()): CaptureCandidate[] {
  const selected = getSelectedCardId();
  const camera = getBoardCamera();
  const viewport = getVisibleBoardViewport();
  const quiet = now - flows.sourceChangedAt >= SOURCE_QUIET_MS;
  const candidates = new Map<string, CaptureCandidate>();
  for (const card of getCanvasCards()) {
    const binding = flowStateOf(card.content);
    if (!binding) continue;
    const key = statusKey(binding.flowId, binding.stateId);
    const stored = flows.snapshots.find((item) => item.flowId === binding.flowId && item.stateId === binding.stateId);
    const refresh = refreshRequests.has(key);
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
  // Camera moves arrive every frame; one look per animation frame is plenty.
  const kickSoon = (): void => {
    if (frame) return;
    frame = window.requestAnimationFrame(() => { frame = 0; runner.kick(); });
  };
  const unsubscribers = [subscribeCanvasCards(kickSoon), subscribeFlows(kickSoon), subscribeCanvasView(kickSoon)];
  // Source-stale captures become due once saves go quiet, with no event to announce it.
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

/** Keeps flow snapshots current while a flow frame is on the Canvas. */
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
