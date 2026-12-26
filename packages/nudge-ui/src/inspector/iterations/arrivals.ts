import { useEffect } from "react";
import { findCardByArtifactId, getCanvasCards, openPage, placeArrivedArtifacts, removeCanvasCard, type CanvasCard } from "../canvas/canvasStore.ts";
import { cardPage } from "../canvas/canvasPages.ts";
import { iterationId } from "../canvas/frameContent.ts";
import { frameLifecycle } from "../canvas/frameLifecycle.ts";
import { canWriteWorkspace } from "../canvas/workspaceLease.ts";
import { showToast } from "../ui/Toast.tsx";
import { listHtmlArtifacts, MAX_LISTED_ARTIFACTS, wasCreatedInThisTab } from "./client.ts";

const POLL_MS = 2000;

/** Artifact IDs this Canvas has already seen; new ones are placed, seen ones stay, `null` starts unknown until first listing. */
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

export function hydrateKnownArtifactIds(ids: readonly string[] | null): void {
  known = ids ? new Set(ids) : null;
}

/** An artifact the person placed by hand; once removed it must not come back on the next listing. */
export function markArtifactKnown(id: string): void {
  if (!known || known.has(id)) return;
  publish(new Set([...known, id]));
}

/** Designs on the canvas that the last listing did not have. */
let missing: ReadonlySet<string> = new Set();

function designsOnCanvas(): string[] {
  return getCanvasCards().flatMap((card) => iterationId(card.content) ?? []);
}

/** A design whose file is gone, deleted or on another branch, has nothing to show. Its edits are kept for when it is back. */
function dropMissing(shown: readonly string[], ids: ReadonlySet<string>): void {
  // Beyond the limit, a design can exist without being listed.
  const gone = ids.size >= MAX_LISTED_ARTIFACTS ? [] : shown.filter((id) => !ids.has(id));
  // One listing can miss a design whose files are just being written.
  const dropped = gone.filter((id) => missing.has(id));
  missing = new Set(gone);
  for (const id of dropped) {
    const card = findCardByArtifactId(id);
    if (card) removeCanvasCard(card.id);
  }
}

export async function checkForArrivedArtifacts(): Promise<void> {
  if (!canWriteWorkspace() || !frameLifecycle().canEdit()) return;
  // Read first: a design that is made while the list is read is not on it.
  const shown = designsOnCanvas();
  const listed = await listHtmlArtifacts();
  // Ownership or a draft lock can change while the listing is read.
  if (!canWriteWorkspace() || !frameLifecycle().canEdit()) return;
  const ids = new Set(listed.map((artifact) => artifact.id));
  dropMissing(shown, ids);
  if (known === null) {
    publish(ids);
    return;
  }
  const seen = known;
  const arrived = listed
    .filter((artifact) => !seen.has(artifact.id) && !wasCreatedInThisTab(artifact.id) && !findCardByArtifactId(artifact.id))
    .sort((left, right) => left.capturedAt - right.capturedAt);
  if (arrived.length > 0) announce(placeArrivedArtifacts(arrived));
  if (ids.size !== seen.size || [...ids].some((id) => !seen.has(id))) publish(ids);
}

function announce(placed: readonly CanvasCard[]): void {
  if (placed.length === 0) return;
  const page = cardPage(placed[0]!);
  showToast({
    tone: "info",
    title: placed.length === 1 ? `Added “${placed[0]!.title || "Untitled design"}”` : `Added ${placed.length} designs`,
    description: "Found in .nudge/artifacts",
    timeout: 6000,
    action: { label: "Open", onClick: () => { openPage(page); } },
  });
}

export function useArtifactArrivals(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    let timer: number | null = null;
    let stopped = false;
    const tick = (): void => {
      timer = null;
      const run = document.visibilityState === "visible" ? checkForArrivedArtifacts() : Promise.resolve();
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

export function resetArtifactArrivals(): void {
  known = null;
  missing = new Set();
  listeners.clear();
}
