import { useSyncExternalStore } from "react";
import { SKETCH_PEN_COLORS, SKETCH_STROKE_COLOR, type SketchPenColor } from "./model.ts";

export type SketchShapeTool = "rectangle" | "ellipse" | "arrow";
export type SketchDrawingTool = "pen" | "eraser" | SketchShapeTool | "text";

export function isSketchShapeTool(tool: SketchDrawingTool): tool is SketchShapeTool {
  return tool === "rectangle" || tool === "ellipse" || tool === "arrow";
}

export interface SketchDrawingToolsSnapshot {
  readonly tool: SketchDrawingTool;
  readonly color: SketchPenColor;
}

const DEFAULT_COLOR = SKETCH_PEN_COLORS.find((color) => color.value === SKETCH_STROKE_COLOR) ?? SKETCH_PEN_COLORS[0];

const DEFAULT_SNAPSHOT: SketchDrawingToolsSnapshot = {
  tool: "pen",
  color: DEFAULT_COLOR,
};

let snapshot = DEFAULT_SNAPSHOT;
const listeners = new Set<() => void>();

function publish(next: SketchDrawingToolsSnapshot): void {
  if (next.tool === snapshot.tool && next.color === snapshot.color) return;
  snapshot = next;
  for (const listener of listeners) {
    try {
      listener();
    } catch {
    }
  }
}

export function getSketchDrawingTools(): SketchDrawingToolsSnapshot {
  return snapshot;
}

export function subscribeSketchDrawingTools(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSketchDrawingTools(): SketchDrawingToolsSnapshot {
  return useSyncExternalStore(subscribeSketchDrawingTools, getSketchDrawingTools, getSketchDrawingTools);
}

export function setSketchDrawingTool(tool: SketchDrawingTool): void {
  publish({ ...snapshot, tool });
}

export function setSketchStrokeColor(color: SketchPenColor): void {
  publish({ tool: snapshot.tool === "eraser" ? "pen" : snapshot.tool, color });
}

export function resetSketchDrawingTool(): void {
  setSketchDrawingTool("pen");
}
