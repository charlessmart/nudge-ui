import { useEffect, useSyncExternalStore } from "react";
import { type FlowSnapshotMetadata, type FlowsResponse, type FlowStateStatus } from "../../transport/flows.ts";
import { NUDGE_UI_FLOW_SNAPSHOTS_PATH, NUDGE_UI_FLOWS_PATH } from "../../transport/routes.ts";
import { getCanvasCards, getSelectedCardId, selectCard, subscribeCanvasCards, syncFlowCards } from "../canvas/canvasStore.ts";
import { flowRouteUrl, flowStateOf, type FlowStateBinding } from "../canvas/frameContent.ts";
import { FLOW_SCENARIO_GLOBAL, type InstalledFlowScenario } from "../canvas/flowScenario.ts";
import { frameLifecycle } from "../canvas/frameLifecycle.ts";
import { replayFlowSteps, waitForAppReady, type ReplayResult } from "./replay.ts";

const POLL_MS = 2000;

export type FlowsLoad = "loading" | "ready" | "failed" | "unavailable";

interface Snapshot extends FlowsResponse {
  readonly load: FlowsLoad;
  readonly replaying: ReadonlySet<string>;
  readonly snapshots: readonly FlowSnapshotMetadata[];
  readonly sourceChangedAt: number;
  readonly liveCardId: string | null;
  readonly snapshotsSupported: boolean;
}

export const statusKey = (flowId: string, stateId: string): string => `${flowId}/${stateId}`;

let snapshot: Snapshot = {
  load: "loading", flows: [], errors: [], status: [], replaying: new Set(), snapshots: [], sourceChangedAt: 0, liveCardId: null, snapshotsSupported: false,
};
let lastBody = "";
/** Cards cannot change while a prompt is copied, so what was read then waits for the next poll. */
let unsynced = false;
let pollUsers = 0;
let pollTimer: number | null = null;
const listeners = new Set<() => void>();

function publish(next: Partial<Snapshot>): void {
  snapshot = { ...snapshot, ...next };
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

async function poll(): Promise<void> {
  try {
    const response = await fetch(NUDGE_UI_FLOWS_PATH, { cache: "no-store", signal: AbortSignal.timeout(10000) });
    if (!response.ok) {
      if (snapshot.load !== "unavailable") publish({ load: "unavailable" });
      return;
    }
    const body = await response.text();
    if (body === lastBody && snapshot.load === "ready") return syncCards();
    lastBody = body;
    unsynced = true;
    const parsed = JSON.parse(body) as FlowsResponse;
    const sourceChanged = snapshot.sourceRevision !== undefined && parsed.sourceRevision !== snapshot.sourceRevision;
    publish({
      load: "ready",
      flows: parsed.flows,
      errors: parsed.errors,
      status: parsed.status,
      snapshots: mergeSnapshots(parsed.snapshots ?? [], snapshot.snapshots),
      snapshotsSupported: Array.isArray(parsed.snapshots),
      sourceRevision: parsed.sourceRevision,
      ...(sourceChanged ? { sourceChangedAt: Date.now() } : {}),
    });
    syncCards();
  } catch {
    if (snapshot.load === "loading") publish({ load: "failed" });
  }
}

function syncCards(): void {
  if (!unsynced || !frameLifecycle().canEdit()) return;
  unsynced = false;
  syncFlowCards(snapshot.flows, { complete: snapshot.errors.length === 0 });
}

function schedule(): void {
  if (pollTimer !== null || pollUsers === 0) return;
  pollTimer = window.setTimeout(() => {
    pollTimer = null;
    void poll().finally(schedule);
  }, POLL_MS);
}

export function mergeSnapshots(polled: readonly FlowSnapshotMetadata[], local: readonly FlowSnapshotMetadata[]): FlowSnapshotMetadata[] {
  const merged = new Map(polled.map((item) => [statusKey(item.flowId, item.stateId), item]));
  for (const item of local) {
    const key = statusKey(item.flowId, item.stateId);
    const known = merged.get(key);
    if (!known || known.capturedAt < item.capturedAt) merged.set(key, item);
  }
  return [...merged.values()];
}

export function useFlowsState(): Snapshot {
  return useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
}

export type FlowFrameSource =
  | { readonly mode: "live" }
  | { readonly mode: "snapshot"; readonly src: string; readonly snapshot: FlowSnapshotMetadata }
  | { readonly mode: "pending" };

export function flowFrameSource(state: Snapshot, cardId: string, binding: Pick<FlowStateBinding, "flowId" | "stateId">): FlowFrameSource {
  if (state.liveCardId === cardId || state.load === "unavailable" || (state.load === "ready" && !state.snapshotsSupported)) return { mode: "live" };
  const stored = state.snapshots.find((item) => item.flowId === binding.flowId && item.stateId === binding.stateId);
  return stored ? { mode: "snapshot", src: flowSnapshotUrl(stored), snapshot: stored } : { mode: "pending" };
}

export function getFlowsSnapshot(): Snapshot {
  return snapshot;
}

export function subscribeFlows(listener: () => void): () => void {
  return subscribe(listener);
}

export function recordFlowSnapshot(metadata: FlowSnapshotMetadata): void {
  const key = statusKey(metadata.flowId, metadata.stateId);
  publish({ snapshots: [...snapshot.snapshots.filter((item) => statusKey(item.flowId, item.stateId) !== key), metadata] });
}

export function flowSnapshotFor(flowId: string, stateId: string): FlowSnapshotMetadata | undefined {
  return snapshot.snapshots.find((item) => item.flowId === flowId && item.stateId === stateId);
}

export function flowSnapshotUrl(metadata: FlowSnapshotMetadata): string {
  return `${window.location.origin}${NUDGE_UI_FLOW_SNAPSHOTS_PATH}/${metadata.flowId}/${metadata.stateId}?captured=${metadata.capturedAt}`;
}

export function isFlowSnapshotDocument(win: Window): boolean {
  try { return win.location.pathname.startsWith(`${NUDGE_UI_FLOW_SNAPSHOTS_PATH}/`); } catch { return false; }
}

export function markFlowStateReplaying(key: string, running: boolean): void {
  const replaying = new Set(snapshot.replaying);
  if (running) replaying.add(key);
  else replaying.delete(key);
  publish({ replaying });
}

export function editFlowFrameLive(cardId: string): void {
  if (getSelectedCardId() !== cardId) selectCard(cardId);
  if (snapshot.liveCardId !== cardId) publish({ liveCardId: cardId });
  watchLiveSelection();
}

export function leaveLiveFlowFrame(): void {
  if (snapshot.liveCardId !== null) publish({ liveCardId: null });
}

let stopWatchingSelection: (() => void) | null = null;

function watchLiveSelection(): void {
  if (stopWatchingSelection) return;
  stopWatchingSelection = subscribeCanvasCards(() => {
    const live = snapshot.liveCardId;
    if (live === null) {
      stopWatchingSelection?.();
      stopWatchingSelection = null;
      return;
    }
    if (getSelectedCardId() !== live || !getCanvasCards().some((card) => card.id === live)) leaveLiveFlowFrame();
  });
}

export function useFlows(): Snapshot {
  useEffect(() => {
    pollUsers += 1;
    if (pollUsers === 1) void poll();
    schedule();
    return () => {
      pollUsers -= 1;
      if (pollUsers === 0 && pollTimer !== null) {
        window.clearTimeout(pollTimer);
        pollTimer = null;
      }
    };
  }, []);
  return useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
}

export function flowStatusFor(status: readonly FlowStateStatus[], flowId: string, stateId: string): FlowStateStatus | undefined {
  return status.find((item) => item.flowId === flowId && item.stateId === stateId);
}

function recordResult(result: FlowStateStatus): void {
  publish({
    status: [...snapshot.status.filter((item) => item.flowId !== result.flowId || item.stateId !== result.stateId), result],
  });
  void fetch(`${NUDGE_UI_FLOWS_PATH}/status`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(result),
    signal: AbortSignal.timeout(10000),
  }).catch(() => {
  });
}

export function unexpectedRedirect(openedPath: string, binding: Pick<FlowStateBinding, "route" | "expectRoute">, base: string): string | null {
  const expected = new URL(binding.expectRoute ?? binding.route, base).pathname;
  return openedPath === expected ? null : `The frame opened ${openedPath} instead of ${expected}.`;
}

function scenarioDiagnostics(installed: InstalledFlowScenario): Partial<FlowStateStatus> {
  const unused = installed.rules.filter((rule) => rule.hits === 0).map((rule) => rule.match);
  return {
    ...(unused.length > 0 ? { unusedRules: unused } : {}),
    ...(installed.passed.length > 0 ? { passedThrough: [...installed.passed] } : {}),
    ...(installed.foreign.length > 0 ? { foreignMatches: [...installed.foreign] } : {}),
    ...(installed.held.length > 0 ? { heldConnections: [...installed.held] } : {}),
  };
}

const RULE_SETTLE_MS = 500;

async function settleRules(win: Window, installed: InstalledFlowScenario): Promise<void> {
  const deadline = Date.now() + RULE_SETTLE_MS;
  while (installed.rules.some((rule) => rule.hits === 0) && Date.now() < deadline) {
    await new Promise<void>((resolve) => { win.setTimeout(resolve, 50); });
  }
}

const replayedDocuments = new WeakSet<Document>();

function wasReloaded(win: Window): boolean {
  const [entry] = win.performance?.getEntriesByType?.("navigation") ?? [];
  return (entry as PerformanceNavigationTiming | undefined)?.type === "reload";
}

export async function reachFlowState(
  win: Window,
  binding: Pick<FlowStateBinding, "route" | "expectRoute" | "steps">,
  options: { readonly focus?: boolean } = {},
): Promise<ReplayResult> {
  const started = Date.now();
  await waitForAppReady(win);
  const misplaced = unexpectedRedirect(win.location.pathname, binding, win.location.href);
  if (misplaced) return { ok: false, durationMs: Date.now() - started, message: misplaced };
  const result = await replayFlowSteps(win, binding.steps, undefined, { waitForReady: false, ...options });
  return { ...result, durationMs: Date.now() - started };
}

export async function recordFlowReplay(binding: Pick<FlowStateBinding, "flowId" | "stateId">, win: Window | null, result: ReplayResult): Promise<FlowStateStatus> {
  const installed = win ? (win as Window & { [FLOW_SCENARIO_GLOBAL]?: InstalledFlowScenario })[FLOW_SCENARIO_GLOBAL] : undefined;
  // The last step can pass on an optimistic screen before the request it starts goes out, so give unused rules a moment.
  if (win && installed && result.ok) await settleRules(win, installed);
  const status: FlowStateStatus = {
    flowId: binding.flowId,
    stateId: binding.stateId,
    at: Date.now(),
    blocked: installed ? [...installed.blocked] : [],
    ...(installed ? scenarioDiagnostics(installed) : {}),
    ...result,
  };
  recordResult(status);
  return status;
}

export async function replayCardFlowState(cardId: string, iframe: HTMLIFrameElement): Promise<void> {
  const binding = flowStateOf(getCanvasCards().find((card) => card.id === cardId)?.content);
  const win = iframe.contentWindow;
  const document = iframe.contentDocument;
  if (!binding || !win || !document || replayedDocuments.has(document)) return;
  // A snapshot is a capture of the state already reached; it has no application to drive.
  if (isFlowSnapshotDocument(win)) return;
  replayedDocuments.add(document);
  // A reload keeps the URL the steps moved to, so restart at the route; the restart reports a real redirect instead of looping.
  if (unexpectedRedirect(win.location.pathname, binding, win.location.href) && wasReloaded(win)) {
    win.location.replace(flowRouteUrl(binding));
    return;
  }
  const key = statusKey(binding.flowId, binding.stateId);
  markFlowStateReplaying(key, true);
  let result: ReplayResult;
  try {
    result = await reachFlowState(win, binding);
  } finally {
    markFlowStateReplaying(key, false);
  }
  await recordFlowReplay(binding, win, result);
}
