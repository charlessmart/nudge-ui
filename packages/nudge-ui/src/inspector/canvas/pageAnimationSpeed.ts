import { NUDGE_UI_MOUNT_ID } from "../../transport/routes.ts";
import { installAnimationClock, type AnimationClock } from "./animationClock.ts";
import { MIN_ANIMATION_SPEED } from "./animationSpeed.ts";
import { dilatePageTimers } from "./pageTimers.ts";

const GSAP_POLL_MS = 500;
/** How long an endless animation that a script starts in a resting page can go on. */
const REST_SWEEP_MS = 1_000;
/** Interactions like :hover and :focus can start CSS animations without a DOM mutation. */
const RESTYLING_EVENTS = ["pointerover", "pointerout", "pointerdown", "pointerup", "focusin", "focusout", "input", "change"] as const;

interface GsapTimeline {
  timeScale(value?: number): number;
}

export interface PageAnimationSpeed {
  apply(speed: number): void;
  /** Holds endless animations still, which a page at rest would otherwise redraw for all the time. */
  rest(resting: boolean): void;
  dispose(): void;
}

function isInspectorNode(node: Node | null): boolean {
  let current = node;
  while (current) {
    if (current instanceof Element && current.id === NUDGE_UI_MOUNT_ID) return true;
    current = current.parentNode ?? (current instanceof ShadowRoot ? current.host : null);
  }
  return false;
}

function isScrollDriven(animation: Animation): boolean {
  const name = animation.timeline?.constructor.name;
  return name === "ScrollTimeline" || name === "ViewTimeline";
}

function isEndless(animation: Animation): boolean {
  return animation.effect?.getComputedTiming?.().iterations === Infinity;
}

function animationTarget(animation: Animation): Element | null {
  // SAFETY: KeyframeEffect is the only AnimationEffect with a target; other effects expose no element.
  const target = (animation.effect as KeyframeEffect | null)?.target;
  return target instanceof Element ? target : null;
}

/** GSAP 3 registers itself on `window` when its ticker first wakes, even when the app imports it as a module. */
function gsapTimeline(win: Window): GsapTimeline | null {
  const timeline = (win as Window & { gsap?: { globalTimeline?: GsapTimeline } }).gsap?.globalTimeline;
  return timeline && typeof timeline.timeScale === "function" ? timeline : null;
}

/** Slows each motion type through the control it reads—document timeline playback rates, GSAP timeScale, dilated clock, and timers—so none is slowed twice. */
export function createPageAnimationSpeed(document: Document = globalThis.document): PageAnimationSpeed {
  const win = document.defaultView;
  let speed = 1;
  let resting = false;
  let restSweep: ReturnType<typeof setInterval> | undefined;
  let clock: AnimationClock | null = null;
  const baseRates = new WeakMap<Animation, number>();
  let gsap: { readonly timeline: GsapTimeline; readonly base: number } | null = null;
  let gsapPoll: ReturnType<typeof setInterval> | undefined;
  let originalAnimate: Element["animate"] | null = null;
  let wrappedAnimate: Element["animate"] | null = null;
  let observer: MutationObserver | null = null;
  let sweepFrame: number | null = null;
  let restoreTimers: (() => void) | null = null;
  const ignored = new WeakSet<Animation>();

  const retime = (animation: Animation): void => {
    let base = baseRates.get(animation);
    if (base === undefined) {
      if (ignored.has(animation) || (speed === 1 && !(resting && isEndless(animation)))) return;
      if (isScrollDriven(animation) || isInspectorNode(animationTarget(animation))) {
        ignored.add(animation);
        return;
      }
      base = animation.playbackRate;
      baseRates.set(animation, base);
    }
    // Setting the rate keeps the current time, so the animation slows where it is instead of jumping.
    const rate = resting && isEndless(animation) ? 0 : base * speed;
    if (animation.playbackRate !== rate) animation.playbackRate = rate;
    // The page may set another rate before the next time.
    if (rate === base) baseRates.delete(animation);
  };

  const sweep = (): void => {
    for (const animation of document.getAnimations?.() ?? []) retime(animation);
  };

  const scheduleSweep = (): void => {
    if (!win || sweepFrame !== null) return;
    sweepFrame = win.requestAnimationFrame(() => {
      sweepFrame = null;
      sweep();
    });
  };

  const retimeGsap = (): void => {
    if (!win) return;
    const timeline = gsapTimeline(win);
    if (gsap && gsap.timeline !== timeline) gsap = null;
    if (!timeline) return;
    gsap ??= { timeline, base: timeline.timeScale() };
    timeline.timeScale(gsap.base * speed);
    if (speed === 1) gsap = null;
  };

  const onAnimationStart = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof Element) || isInspectorNode(target)) return;
    const pseudo = (event as AnimationEvent | TransitionEvent).pseudoElement;
    for (const animation of target.getAnimations(pseudo ? { subtree: true } : undefined)) retime(animation);
  };

  const listen = (): void => {
    if (!win || originalAnimate) return;
    document.addEventListener("animationstart", onAnimationStart, true);
    // `transitionrun` fires when the transition is created, before any delay, so the delay is slowed too.
    document.addEventListener("transitionrun", onAnimationStart, true);
    observer = new win.MutationObserver(scheduleSweep);
    observer.observe(document, { subtree: true, childList: true, attributes: true });
    for (const type of RESTYLING_EVENTS) document.addEventListener(type, scheduleSweep, { capture: true, passive: true });
    win.addEventListener("resize", scheduleSweep);
    win.addEventListener("hashchange", scheduleSweep);
    const prototype = win.Element.prototype;
    const original = prototype.animate;
    originalAnimate = original;
    wrappedAnimate = function animate(this: Element, ...args: Parameters<Element["animate"]>): Animation {
      const animation = original.apply(this, args);
      retime(animation);
      return animation;
    };
    prototype.animate = wrappedAnimate;
    gsapPoll = setInterval(() => {
      if (gsapTimeline(win) !== gsap?.timeline) retimeGsap();
    }, GSAP_POLL_MS);
    // Paused animations run near zero, so timers stretch no further than the slowest speed.
    restoreTimers = dilatePageTimers(win, () => Math.max(speed, MIN_ANIMATION_SPEED));
  };

  const stopListening = (): void => {
    if (!win || !originalAnimate) return;
    if (!resting) document.removeEventListener("animationstart", onAnimationStart, true);
    document.removeEventListener("transitionrun", onAnimationStart, true);
    observer?.disconnect();
    observer = null;
    for (const type of RESTYLING_EVENTS) document.removeEventListener(type, scheduleSweep, true);
    win.removeEventListener("resize", scheduleSweep);
    win.removeEventListener("hashchange", scheduleSweep);
    if (sweepFrame !== null) win.cancelAnimationFrame(sweepFrame);
    sweepFrame = null;
    // Another script may have wrapped `animate` after us; unwrapping then would drop its wrapper.
    if (win.Element.prototype.animate === wrappedAnimate) win.Element.prototype.animate = originalAnimate;
    originalAnimate = null;
    wrappedAnimate = null;
    clearInterval(gsapPoll);
    gsapPoll = undefined;
    restoreTimers?.();
    restoreTimers = null;
  };

  const apply = (next: number): void => {
    if (!win || !(next > 0) || next === speed) return;
    speed = next;
    // Installed only once the page is first slowed; a host may already have put it in `<head>`.
    if (speed !== 1) clock ??= installAnimationClock(win);
    clock?.setRate(speed);
    sweep();
    retimeGsap();
    if (speed === 1) stopListening();
    else listen();
  };

  const rest = (next: boolean): void => {
    if (next === resting) return;
    resting = next;
    clearInterval(restSweep);
    if (resting) {
      document.addEventListener("animationstart", onAnimationStart, true);
      restSweep = setInterval(sweep, REST_SWEEP_MS);
    } else if (speed === 1) {
      document.removeEventListener("animationstart", onAnimationStart, true);
    }
    sweep();
  };

  return {
    apply,
    rest,
    dispose() {
      rest(false);
      apply(1);
      stopListening();
    },
  };
}
