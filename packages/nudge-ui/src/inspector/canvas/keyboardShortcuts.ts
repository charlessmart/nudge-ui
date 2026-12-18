import { isAppInUse } from "./viewStore.ts";

export type CanvasInteractionTool = "select" | "design" | "comment" | "sketch" | "debug";

export const APP_INTERACTION_KEY = "KeyA";

export type InspectionView = "outlines" | "explode";

/** D picks the Inspection tool; O and X switch its views. X, not E, for Explode: E picks the eraser while sketching. */
export const INSPECTION_SHORTCUTS = {
  tool: { code: "KeyD", label: "D" },
  outlines: { code: "KeyO", label: "O" },
  explode: { code: "KeyX", label: "X" },
} as const;

export function inspectionViewForCode(code: string): InspectionView | null {
  if (code === INSPECTION_SHORTCUTS.outlines.code) return "outlines";
  if (code === INSPECTION_SHORTCUTS.explode.code) return "explode";
  return null;
}

export function canvasZoomStepForEvent(event: Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "altKey">): -1 | 1 | null {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return null;
  if (event.code === "Equal" || event.code === "NumpadAdd") return 1;
  if (event.code === "Minus" || event.code === "NumpadSubtract") return -1;
  return null;
}

export function canvasToolForCode(code: string): CanvasInteractionTool | null {
  if (code === "KeyV") return "design";
  if (code === "KeyC") return "comment";
  if (code === "KeyP") return "sketch";
  if (code === INSPECTION_SHORTCUTS.tool.code || inspectionViewForCode(code)) return "debug";
  return null;
}

export function canvasToolForEvent(event: KeyboardEvent): CanvasInteractionTool | null {
  if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  return canvasToolForCode(event.code);
}

/** Marks a consumed key as handled on the window capture phase, ahead of page shortcuts, unless the user is working the app; `always` chords win in every mode. */
export function claimShortcutKey(event: KeyboardEvent, options: { readonly always?: boolean } = {}): void {
  event.preventDefault();
  if (options.always || !isAppInUse()) event.stopPropagation();
}
