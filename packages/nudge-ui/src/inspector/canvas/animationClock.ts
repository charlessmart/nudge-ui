// Serialized into the page by hosts and the renderer, so it must stay self-contained: no imports, module values, or outside helpers.

export const ANIMATION_CLOCK_GLOBAL = "__nudgeUiAnimationClock";

export interface AnimationClock {
  readonly rate: number;
  setRate(rate: number): void;
}

/** Dilates performance.now() and rAF timestamps by rate, keeping page time monotonic; Date.now() stays wall-clock, so install before libraries capture the clock. */
export function installAnimationClock(win: Window): AnimationClock {
  const scope = win as Window & { [ANIMATION_CLOCK_GLOBAL]?: AnimationClock };
  // Serialized without its module, so the key is spelled out rather than read from the constant.
  const existing = scope.__nudgeUiAnimationClock;
  if (existing) return existing;
  const performance = win.performance;
  const realNow = performance.now.bind(performance);
  const realRequestFrame = typeof win.requestAnimationFrame === "function" ? win.requestAnimationFrame.bind(win) : null;
  let rate = 1;
  let realAnchor = realNow();
  let pageAnchor = realAnchor;
  const toPageTime = (real: number): number => pageAnchor + (real - realAnchor) * rate;
  const clock: AnimationClock = {
    get rate() {
      return rate;
    },
    setRate(next) {
      if (!(next > 0) || next === rate) return;
      const real = realNow();
      pageAnchor = toPageTime(real);
      realAnchor = real;
      rate = next;
    },
  };
  Object.defineProperty(performance, "now", { configurable: true, writable: true, value: () => toPageTime(realNow()) });
  if (realRequestFrame) {
    win.requestAnimationFrame = (callback) => realRequestFrame((time) => callback(toPageTime(time)));
  }
  Object.defineProperty(win, "__nudgeUiAnimationClock", { configurable: true, value: clock });
  return clock;
}

export const ANIMATION_CLOCK_SCRIPT = `(${installAnimationClock.toString()})(window);`;
