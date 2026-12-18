// Shared by the controller store and renderer frames; keep free of React.

export interface DebugViewState {
  readonly outlines: boolean;
  readonly xray: boolean;
  readonly spacing: boolean;
  readonly animationSpeed: number;
}

export const DEBUG_VIEW_OFF: DebugViewState = { outlines: false, xray: false, spacing: false, animationSpeed: 1 };

export function isDebugViewState(value: unknown): value is DebugViewState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.outlines === "boolean"
    && typeof candidate.xray === "boolean"
    && typeof candidate.spacing === "boolean"
    && typeof candidate.animationSpeed === "number"
    && candidate.animationSpeed > 0
    && candidate.animationSpeed <= 1;
}
