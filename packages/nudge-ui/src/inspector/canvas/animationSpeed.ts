export const MIN_ANIMATION_SPEED = 0.1;
export const MAX_ANIMATION_SPEED = 1;
export const ANIMATION_SPEED_STEP = 0.1;

/** Paused speed: a hair above zero, since the page's clock and timers need a positive rate. */
export const PAUSED_ANIMATION_SPEED = 0.001;

export function snapAnimationSpeed(speed: number): number {
  const snapped = Math.round(speed / ANIMATION_SPEED_STEP) * ANIMATION_SPEED_STEP;
  return Number(Math.min(MAX_ANIMATION_SPEED, Math.max(MIN_ANIMATION_SPEED, snapped)).toFixed(1));
}

export function animationSpeedToPosition(speed: number): number {
  return Math.min(1, Math.max(0, speed / MAX_ANIMATION_SPEED));
}

export function animationSpeedAtPosition(position: number): number {
  return snapAnimationSpeed(position * MAX_ANIMATION_SPEED);
}

export function formatAnimationSpeed(speed: number): string {
  return `${speed}×`;
}
