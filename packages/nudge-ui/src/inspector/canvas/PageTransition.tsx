import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactElement } from "react";
import { getFocusedCardId, useActivePage } from "./canvasStore.ts";
import { pageTitle } from "./pageTitle.ts";
import { getRegisteredFrames } from "./projection.ts";

/** Covers the canvas while another page takes its place, so that it is clear that this is a different canvas. */
interface PageTransition {
  readonly verb: "Creating" | "Opening";
  readonly title: string;
}

/** Long enough to read. */
const SHOWN_MS = { Creating: 900, Opening: 350 } as const;
/** A page that is slow to answer can load in view. */
const PATIENCE_MS = 4_000;
const LEAVE_MS = 180;

let creating: PageTransition | null = null;
let covered = false;
const listeners = new Set<() => void>();

function setCreating(next: PageTransition | null): void {
  creating = next;
  listeners.forEach((listener) => listener());
}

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

/** Shows that a page is being made until `make` is done and the page is open, or until it fails. */
export async function whileCreatingPage<T>(title: string, make: () => Promise<T>): Promise<T> {
  setCreating({ verb: "Creating", title });
  try { return await make(); }
  finally { setCreating(null); }
}

export function PageTransitionOverlay(): ReactElement | null {
  const page = useActivePage();
  const making = useSyncExternalStore(subscribe, () => creating, () => creating);
  const [shown, setShown] = useState<PageTransition | null>(null);
  const [leaving, setLeaving] = useState(false);
  const pageRef = useRef(page);
  const shownRef = useRef<PageTransition | null>(null);
  const sinceRef = useRef(0);

  // Before the browser paints, so that the other page never shows uncovered.
  useLayoutEffect(() => {
    const opened = pageRef.current !== page;
    pageRef.current = page;
    if (!making && !opened) return;
    const next: PageTransition = making ?? { verb: shownRef.current?.verb ?? "Opening", title: pageTitle(page) };
    if (!shownRef.current) sinceRef.current = Date.now();
    shownRef.current = next;
    setShown(next);
    setLeaving(false);
  }, [making, page]);

  const covers = shown !== null;
  useLayoutEffect(() => {
    setCovered(covers);
    return () => setCovered(false);
  }, [covers]);

  useEffect(() => {
    if (!shown || making) return;
    const openedAt = Date.now();
    let done: number | undefined;
    const timer = window.setInterval(() => {
      const now = Date.now();
      const cardId = getFocusedCardId();
      const ready = cardId === null || getRegisteredFrames().has(cardId);
      if (now - sinceRef.current < SHOWN_MS[shown.verb] || (!ready && now - openedAt < PATIENCE_MS)) return;
      window.clearInterval(timer);
      setLeaving(true);
      done = window.setTimeout(() => {
        shownRef.current = null;
        setShown(null);
      }, LEAVE_MS);
    }, 50);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(done);
    };
  }, [making, shown]);

  if (!shown) return null;
  return (
    <div className="page-transition" data-test="page-transition" data-leaving={leaving ? "true" : undefined} role="status">
      <span className="page-transition__spinner" aria-hidden="true" />
      <span className="page-transition__verb">{shown.verb === "Creating" ? "Creating a page" : "Opening"}</span>
      <strong className="page-transition__title">{shown.title}</strong>
    </div>
  );
}
