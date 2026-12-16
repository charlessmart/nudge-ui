import { useEffect } from "react";
import { findCardByArtifactId, placeArrivedArtifacts, type CanvasCard } from "../canvas/canvasStore.ts";
import { frameLifecycle } from "../canvas/frameLifecycle.ts";
import { canWriteWorkspace } from "../canvas/workspaceLease.ts";
import { showToast } from "../ui/Toast.tsx";
import { listHtmlArtifacts, wasCreatedInThisTab } from "./client.ts";

const POLL_MS = 2000;

/**
 * Artifact IDs this Canvas has already seen in `.nudge/artifacts`, saved with the session. An artifact outside the
 * set is new and is placed; one inside it stays where the person left it, including off the Canvas after they
 * removed its frame. `null` until the first listing of a session without a saved set, which is taken as already
 * seen so opening the editor never floods the Canvas.
 */
let known: Set<string> | null = null;
const listeners = new Set<() => void>();

function publish(next: Set<string>): void {
  known = next;
  listeners.forEach((listener) => listener());
}

export function subscribeKnownArtifacts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getKnownArtifactIds(): readonly string[] | null {
  return known ? [...known] : null;
}

/** Called on session hydration; a session saved without the set starts unknown. */
export function hydrateKnownArtifactIds(ids: readonly string[] | null): void {
  known = ids ? new Set(ids) : null;
}

/** An artifact the person placed by hand; once removed it must not come back on the next listing. */
export function markArtifactKnown(id: string): void {
  if (!known || known.has(id)) return;
  publish(new Set([...known, id]));
}

/** Reads the folder once and places anything new. Exported for tests; the hook polls it. */
export async function checkForArrivedArtifacts(): Promise<void> {
  if (!canWriteWorkspace() || !frameLifecycle().canEdit()) return;
  const listed = await listHtmlArtifacts();
  // Ownership or a draft lock can change while the listing is read.
  if (!canWriteWorkspace() || !frameLifecycle().canEdit()) return;
  const ids = new Set(listed.map((artifact) => artifact.id));
  if (known === null) {
    publish(ids);
    return;
  }
  const seen = known;
  const arrived = listed
    .filter((artifact) => !seen.has(artifact.id) && !wasCreatedInThisTab(artifact.id) && !findCardByArtifactId(artifact.id))
    .sort((left, right) => left.capturedAt - right.capturedAt);
  if (arrived.length > 0) announce(placeArrivedArtifacts(arrived));
  // Deleted artifacts leave the set, so it stays as small as the folder.
  if (ids.size !== seen.size || [...ids].some((id) => !seen.has(id))) publish(ids);
}

function announce(placed: readonly CanvasCard[]): void {
  if (placed.length === 0) return;
  const title = placed.length === 1
    ? `Added “${placed[0]!.title || "Untitled frame"}” to the Canvas`
    : `Added ${placed.length} frames to the Canvas`;
  showToast({ tone: "info", title, description: "Found in .nudge/artifacts" });
}

/** Watches `.nudge/artifacts` while the Canvas is shown, so frames an agent writes appear without being added by hand. */
export function useArtifactArrivals(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    let timer: number | null = null;
    let stopped = false;
    const tick = (): void => {
      timer = null;
      const run = document.visibilityState === "visible" ? checkForArrivedArtifacts() : Promise.resolve();
      // A dev server restart or an older host without the listing route is retried on the next tick.
      void run.catch(() => undefined).finally(() => {
        if (!stopped) timer = window.setTimeout(tick, POLL_MS);
      });
    };
    tick();
    return () => {
      stopped = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [enabled]);
}

/** Test reset. */
export function resetArtifactArrivals(): void {
  known = null;
  listeners.clear();
}
