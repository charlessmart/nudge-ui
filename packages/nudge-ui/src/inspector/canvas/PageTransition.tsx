import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactElement } from "react";
import { getFocusedCardId, useActivePage } from "./canvasStore.ts";
import { pageTitle } from "./pageTitle.ts";
import { getRegisteredFrames } from "./projection.ts";

/** Long enough to read. */
const SHOWN_MS = 350;
/** A page that is slow to answer can load in view. */
const PATIENCE_MS = 4_000;
const LEAVE_MS = 180;

let covered = false;
const listeners = new Set<() => void>();

function setCovered(next: boolean): void {
  if (covered === next) return;
  covered = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** What is drawn over the frames from outside the canvas stays away while they are covered. */
export function usePageCovered(): boolean {
  return useSyncExternalStore(subscribe, () => covered, () => covered);
}

/** Covers the canvas while a component takes its place, or gives it back. */
export function PageTransitionOverlay(): ReactElement | null {
  const page = useActivePage();
  const [shown, setShown] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const pageRef = useRef(page);

  // Before the browser paints, so that the other page never shows uncovered.
  useLayoutEffect(() => {
    if (pageRef.current === page) return;
    pageRef.current = page;
    setShown(pageTitle(page));
    setLeaving(false);
  }, [page]);

  const covers = shown !== null;
  useLayoutEffect(() => {
    setCovered(covers);
    return () => setCovered(false);
  }, [covers]);

  useEffect(() => {
    if (shown === null) return;
    const openedAt = Date.now();
    let done: number | undefined;
    const timer = window.setInterval(() => {
      const now = Date.now();
      const cardId = getFocusedCardId();
      const ready = cardId === null || getRegisteredFrames().has(cardId);
      if (now - openedAt < SHOWN_MS || (!ready && now - openedAt < PATIENCE_MS)) return;
      window.clearInterval(timer);
      setLeaving(true);
      done = window.setTimeout(() => setShown(null), LEAVE_MS);
    }, 50);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(done);
    };
  }, [shown]);

  if (shown === null) return null;
  return (
    <div className="page-transition" data-test="page-transition" data-leaving={leaving ? "true" : undefined} role="status">
      <span className="page-transition__spinner" aria-hidden="true" />
      <span className="page-transition__verb">Opening</span>
      <strong className="page-transition__title">{shown}</strong>
    </div>
  );
}
