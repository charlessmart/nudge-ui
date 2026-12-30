import { useEffect, useSyncExternalStore } from "react";
import { NUDGE_ARTIFACTS_DIRECTORY, type HtmlArtifactMetadata } from "../../transport/artifacts.ts";
import { findCardByArtifactId, getCanvasCards, placeDesigns, revealCanvasCard, syncDesigns, UNTITLED_DESIGN, type CanvasCard } from "../canvas/canvasStore.ts";
import { iterationId } from "../canvas/frameContent.ts";
import { frameLifecycle } from "../canvas/frameLifecycle.ts";
import { canWriteWorkspace } from "../canvas/workspaceLease.ts";
import { showToast } from "../ui/Toast.tsx";
import { listHtmlArtifacts, MAX_LISTED_ARTIFACTS, wasCreatedInThisTab } from "./client.ts";

const POLL_MS = 2000;

/** The unlinked frames of the project, as of the last listing. */
export interface DesignsOnDisk {
  readonly load: "loading" | "ready" | "failed";
  readonly designs: readonly HtmlArtifactMetadata[];
}

let onDisk: DesignsOnDisk = { load: "loading", designs: [] };
const diskListeners = new Set<() => void>();

function publishDesigns(next: DesignsOnDisk): void {
  if (JSON.stringify(next) === JSON.stringify(onDisk)) return;
  onDisk = next;
  diskListeners.forEach((listener) => listener());
}

function subscribeDesigns(listener: () => void): () => void {
  diskListeners.add(listener);
  return () => { diskListeners.delete(listener); };
}

export function getDesignsOnDisk(): DesignsOnDisk {
  return onDisk;
}

export function useDesignsOnDisk(): DesignsOnDisk {
  return useSyncExternalStore(subscribeDesigns, getDesignsOnDisk, getDesignsOnDisk);
}

/** For a file that was just deleted, which the next listing finds out later. */
export function dropDesign(id: string): void {
  publishDesigns({ ...onDisk, designs: onDisk.designs.filter((design) => design.id !== id) });
}

/** A file that goes away and comes back, such as with a branch, is not new. */
const MAX_KNOWN = 1_000;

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

/** What the last listing had. */
let listedBefore: ReadonlySet<string> = new Set();

function designsOnCanvas(): string[] {
  return getCanvasCards().flatMap((card) => iterationId(card.content) ?? []);
}

function goneFrom(ids: ReadonlySet<string>, shown: readonly string[]): ReadonlySet<string> {
  // Beyond the limit, a design can exist without being listed. And one listing can miss a design that is just being written.
  const gone = ids.size >= MAX_LISTED_ARTIFACTS ? [] : shown.filter((id) => !ids.has(id) && !listedBefore.has(id));
  listedBefore = ids;
  return new Set(gone);
}

export async function checkForArrivedArtifacts(): Promise<void> {
  if (!canWriteWorkspace()) return;
  // Read first: a design that is made while the list is read is not on it.
  const shown = designsOnCanvas();
  let listed: HtmlArtifactMetadata[];
  try {
    listed = await listHtmlArtifacts();
  } catch {
    if (onDisk.load === "loading") publishDesigns({ load: "failed", designs: [] });
    return;
  }
  publishDesigns({ load: "ready", designs: listed });
  // Ownership or a draft lock can change while the listing is read.
  if (!canWriteWorkspace() || !frameLifecycle().canEdit()) return;
  const ids = new Set(listed.map((artifact) => artifact.id));
  syncDesigns(listed, goneFrom(ids, shown));
  const seen = known;
  if (seen) {
    const arrived = listed
      .filter((artifact) => !seen.has(artifact.id) && !wasCreatedInThisTab(artifact.id) && !findCardByArtifactId(artifact.id))
      .sort((left, right) => left.capturedAt - right.capturedAt);
    if (arrived.length > 0) announce(placeDesigns(arrived));
  }
  if (!seen || [...ids].some((id) => !seen.has(id))) publish(new Set([...seen ?? [], ...ids].slice(-MAX_KNOWN)));
}

function announce(placed: readonly CanvasCard[]): void {
  const [first] = placed;
  if (!first) return;
  showToast({
    tone: "info",
    title: placed.length === 1 ? `Added “${first.title || UNTITLED_DESIGN}”` : `Added ${placed.length} unlinked frames`,
    description: `Found in ${NUDGE_ARTIFACTS_DIRECTORY}`,
    timeout: 6000,
    action: { label: "Show", onClick: () => revealCanvasCard(first.id) },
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
  listedBefore = new Set();
  onDisk = { load: "loading", designs: [] };
  listeners.clear();
  diskListeners.clear();
}
