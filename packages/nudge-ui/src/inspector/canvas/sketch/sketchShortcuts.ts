import { isEditableEvent } from "../../shell/shortcuts.ts";
import type { SketchDrawingTool } from "../../sketch/drawingTools.ts";

/** Single-key tool shortcuts shown in tooltips; O and P belong to the sketch bar once the sketch is open. */
export const SKETCH_TOOL_SHORTCUTS = { pen: "P", eraser: "E", rectangle: "R", ellipse: "O", arrow: "L", text: "T" } as const;

const SKETCH_TOOL_CODES: Readonly<Record<string, SketchDrawingTool>> = {
  KeyP: "pen",
  KeyE: "eraser",
  KeyR: "rectangle",
  KeyO: "ellipse",
  KeyL: "arrow",
  KeyT: "text",
};

export function sketchToolForEvent(event: KeyboardEvent): SketchDrawingTool | null {
  if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || isEditableEvent(event)) return null;
  return SKETCH_TOOL_CODES[event.code] ?? null;
}

export function sketchHistoryActionForEvent(event: KeyboardEvent): "undo" | "redo" | null {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || isEditableEvent(event)) return null;
  const key = event.key.toLowerCase();
  if (key === "z") return event.shiftKey ? "redo" : "undo";
  return key === "y" && !event.shiftKey ? "redo" : null;
}
