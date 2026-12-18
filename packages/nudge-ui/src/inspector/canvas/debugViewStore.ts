import { useSyncExternalStore } from "react";

function createStore<T>(initial: T): {
  get: () => T;
  set: (next: T) => void;
  use: () => T;
} {
  let value = initial;
  const listeners = new Set<() => void>();
  const get = (): T => value;
  return {
    get,
    set(next) {
      if (Object.is(next, value)) return;
      value = next;
      for (const listener of listeners) listener();
    },
    use: () => useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      get,
      get,
    ),
  };
}

// Inspection views apply only while the tool is active; outlines and spacing persist, while Explode, speed, and pause reset when put away.
const outlinesView = createStore<boolean>(false);

export const getOutlinesView = outlinesView.get;
export const setOutlinesView = outlinesView.set;
export const useOutlinesView = outlinesView.use;

const explodeView = createStore<boolean>(false);

export const getExplodeView = explodeView.get;
export const setExplodeView = explodeView.set;
export const useExplodeView = explodeView.use;

const spacingView = createStore<boolean>(false);

export const getSpacingView = spacingView.get;
export const setSpacingView = spacingView.set;
export const useSpacingView = spacingView.use;

export const DEFAULT_ANIMATION_SPEED = 0.3;
const animationSpeed = createStore<number>(DEFAULT_ANIMATION_SPEED);

export const getAnimationSpeed = animationSpeed.get;
export const setAnimationSpeed = animationSpeed.set;
export const useAnimationSpeed = animationSpeed.use;

const animationsPaused = createStore<boolean>(false);

export const getAnimationsPaused = animationsPaused.get;
export const setAnimationsPaused = animationsPaused.set;
export const useAnimationsPaused = animationsPaused.use;

const inspectionBarHeight = createStore<number>(0);

export const setInspectionBarHeight = inspectionBarHeight.set;
export const useInspectionBarHeight = inspectionBarHeight.use;
