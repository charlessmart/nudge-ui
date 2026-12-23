import { getElementWindow } from "../runtime/domRealm.ts";

/** Calls back when the element's box changes size or place, whatever the reason. */
export function observeSelectedGeometry(element: HTMLElement, onChange: () => void): () => void {
  const view = getElementWindow(element);
  const {
    IntersectionObserver: IntersectionObserverCtor,
    MutationObserver: MutationObserverCtor,
    ResizeObserver: ResizeObserverCtor,
  } = view;
  let frame: number | null = null;
  let place: IntersectionObserver | null = null;

  function schedule(): void {
    if (frame !== null) return;
    frame = view.requestAnimationFrame(() => {
      frame = null;
      onChange();
      watchPlace();
    });
  }

  /** Observes exactly the area the element is in now, so that leaving it for any reason is reported. */
  function watchPlace(visiblePart = 1): void {
    place?.disconnect();
    if (!IntersectionObserverCtor) return;
    const { top, right, bottom, left } = element.getBoundingClientRect();
    const { clientWidth, clientHeight } = view.document.documentElement;
    const area = [top, clientWidth - right, clientHeight - bottom, left].map((inset) => `${-Math.floor(inset)}px`).join(" ");
    let isFirst = true;
    place = new IntersectionObserverCtor(([entry]) => {
      const part = entry!.intersectionRatio;
      if (!isFirst) schedule();
      // A scroller cuts part of it off. From here on, that much of it is normal.
      else if (visiblePart === 1 && part < 1) watchPlace(part || Number.EPSILON);
      isFirst = false;
    }, { root: view.document, rootMargin: area, threshold: visiblePart });
    place.observe(element);
  }

  type ScrollTarget = Window | Document | HTMLElement;
  let scrollTargets: ScrollTarget[] = [];

  function unbindScrollTargets(): void {
    for (const target of scrollTargets) target.removeEventListener("scroll", schedule, true);
    scrollTargets = [];
  }

  function bindScrollTargets(): void {
    unbindScrollTargets();
    const targets: ScrollTarget[] = [view, view.document];
    let ancestor = element.parentElement;
    while (ancestor) {
      targets.push(ancestor);
      ancestor = ancestor.parentElement;
    }
    scrollTargets = [...new Set(targets)];
    for (const target of scrollTargets) target.addEventListener("scroll", schedule, true);
  }

  const resizeObserver = ResizeObserverCtor
    ? new ResizeObserverCtor(schedule)
    : null;
  // The outline goes around padding and borders too.
  resizeObserver?.observe(element, { box: "border-box" });

  let observedParent: HTMLElement | null = null;
  const mutationObserver = MutationObserverCtor ? new MutationObserverCtor(() => {
    const currentParent = element.parentElement;
    if (currentParent !== observedParent) {
      observedParent = currentParent;
      mutationObserver?.disconnect();
      if (observedParent) mutationObserver?.observe(observedParent, { childList: true });
      bindScrollTargets();
    }
    schedule();
  }) : null;
  observedParent = element.parentElement;
  if (observedParent) mutationObserver?.observe(observedParent, { childList: true });

  view.addEventListener("resize", schedule);
  bindScrollTargets();
  watchPlace();

  return () => {
    if (frame !== null) view.cancelAnimationFrame(frame);
    place?.disconnect();
    resizeObserver?.disconnect();
    mutationObserver?.disconnect();
    view.removeEventListener("resize", schedule);
    unbindScrollTargets();
  };
}
