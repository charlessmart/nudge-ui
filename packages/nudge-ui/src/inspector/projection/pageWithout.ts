import { applyRendererProjection } from "../canvas/rendererStylesheet.ts";
import { compileDraftProjection, type DraftProjectionSource } from "./draftProjection.ts";

function isTransition(animation: Animation): boolean {
  return "transitionProperty" in animation;
}

function keepScrollPositions(): () => void {
  const scrolled = Array.from(document.querySelectorAll("*")).flatMap((element) => {
    const { scrollLeft: left, scrollTop: top } = element;
    return left !== 0 || top !== 0 ? [{ element, left, top }] : [];
  });
  return () => {
    for (const { element, left, top } of scrolled) {
      if (element.scrollLeft !== left || element.scrollTop !== top) element.scrollTo({ left, top, behavior: "instant" });
    }
  };
}

/**
 * Reads this page as it is without some of the edits on it. They are back before the browser paints, so nobody sees them gone.
 * `rest` is what stays on the page meanwhile, and `all` is what it goes back to.
 */
export function readPageWithout<T>(rest: DraftProjectionSource, all: DraftProjectionSource, read: () => T): T {
  const restoreScrollPositions = keepScrollPositions();
  const running = new Set(document.getAnimations?.());
  const show = (source: DraftProjectionSource): void => {
    applyRendererProjection(compileDraftProjection(source));
    // An eased property starts from the value it had, which is the edited one.
    for (const animation of document.getAnimations?.() ?? []) if (isTransition(animation) && !running.has(animation)) animation.cancel();
  };
  show(rest);
  try {
    return read();
  } finally {
    show(all);
    restoreScrollPositions();
  }
}
