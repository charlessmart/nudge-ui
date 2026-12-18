import { getCanvasResizeEdges, type CanvasResizeDirection } from "../canvas/canvasResize.ts";
import { getElementComputedStyle } from "../runtime/domRealm.ts";
import { isPageTarget } from "../selection/pageTarget.ts";
import type { StyleDeclaration } from "../tokens/editActions.ts";
import { toPixels, toRect, type Rect } from "./overlayGeometry.ts";


export type ResizeHandle = Extract<CanvasResizeDirection, "right" | "bottom" | "bottom-right">;

export const RESIZE_HANDLES = ["bottom-right", "right", "bottom"] as const satisfies readonly ResizeHandle[];

export type ResizeCursor = "ew-resize" | "ns-resize" | "nwse-resize";

export const RESIZE_HANDLE_SIZE = 8;
const HIT_REACH_PER_SIZE = 0.75;
const EDGE_HANDLE_MIN_SPAN = 3;

type SizeProperty = "width" | "height";

interface AxisPlan {
  property: SizeProperty;
  dragAxis: "x" | "y";
  startBorderBox: number;
  scale: number;
  boxOffset: number;
  startValue: number;
  flexFixes: StyleDeclaration[];
}

export interface ResizePlan {
  element: HTMLElement;
  handle: ResizeHandle;
  width: AxisPlan | null;
  height: AxisPlan | null;
}

export interface ResizeSize {
  width: number | null;
  height: number | null;
}

interface Point {
  x: number;
  y: number;
}

const SHIFT_STEP = 8;
const EPSILON = 0.5;

const REPLACED_ELEMENTS = new Set(["img", "video", "canvas", "iframe", "embed", "object", "svg", "input", "select", "textarea", "button", "picture"]);

export function isResizeHandle(value: string): value is ResizeHandle {
  return RESIZE_HANDLES.some((handle) => handle === value);
}

export function resizeCursor(handle: ResizeHandle): ResizeCursor {
  switch (handle) {
    case "right":
      return "ew-resize";
    case "bottom":
      return "ns-resize";
    case "bottom-right":
      return "nwse-resize";
  }
}

export function isResizable(element: HTMLElement): boolean {
  if (!element.isConnected || isPageTarget(element) || element === element.ownerDocument.documentElement) return false;
  const style = getElementComputedStyle(element);
  const display = style.display;
  if (display === "none" || display === "contents") return false;
  if (display.startsWith("table-") && display !== "table-caption") return false;
  if (display === "inline" && !REPLACED_ELEMENTS.has(element.localName)) return false;
  return true;
}

export function visibleResizeHandles(rect: Rect, handleSize: number): ResizeHandle[] {
  const minSpan = handleSize * EDGE_HANDLE_MIN_SPAN;
  return RESIZE_HANDLES.filter((handle) =>
    handle === "bottom-right" || (handle === "right" ? rect.height >= minSpan : rect.width >= minSpan));
}

function handleCentre(rect: Rect, handle: ResizeHandle): Point {
  const edges = getCanvasResizeEdges(handle);
  return {
    x: edges.horizontal === "right" ? rect.left + rect.width : rect.left + rect.width / 2,
    y: edges.vertical === "bottom" ? rect.top + rect.height : rect.top + rect.height / 2,
  };
}

export function getResizeHandleAtPoint(element: HTMLElement, x: number, y: number, handleSize: number): ResizeHandle | null {
  const rect = toRect(element.getBoundingClientRect());
  if (rect.width <= 0 || rect.height <= 0 || !(handleSize > 0)) return null;
  const reach = handleSize * HIT_REACH_PER_SIZE;
  const insideX = Math.min(reach, rect.width / 4);
  const insideY = Math.min(reach, rect.height / 4);
  const hit = visibleResizeHandles(rect, handleSize).find((handle) => {
    const edges = getCanvasResizeEdges(handle);
    const centre = handleCentre(rect, handle);
    const dx = x - centre.x;
    const dy = y - centre.y;
    const withinX = edges.horizontal ? dx >= -insideX && dx <= reach : Math.abs(dx) <= reach;
    const withinY = edges.vertical ? dy >= -insideY && dy <= reach : Math.abs(dy) <= reach;
    return withinX && withinY;
  });
  return hit && isResizable(element) ? hit : null;
}

function layoutScale(element: HTMLElement, property: SizeProperty, onScreen: number): number {
  const layout = property === "width" ? element.offsetWidth : element.offsetHeight;
  if (!(layout > 0) || !(onScreen > 0) || Math.abs(onScreen - layout) < 1) return 1;
  return onScreen / layout;
}

function flexMainAxis(element: HTMLElement): SizeProperty | null {
  const parent = element.parentElement;
  if (!parent) return null;
  const parentStyle = getElementComputedStyle(parent);
  if (parentStyle.display !== "flex" && parentStyle.display !== "inline-flex") return null;
  const position = getElementComputedStyle(element).position;
  if (position === "absolute" || position === "fixed") return null;
  return parentStyle.flexDirection.startsWith("column") ? "height" : "width";
}

function flexFixes(element: HTMLElement, property: SizeProperty): StyleDeclaration[] {
  if (flexMainAxis(element) !== property) return [];
  const style = getElementComputedStyle(element);
  const fixes: StyleDeclaration[] = [];
  const grow = style.flexGrow || style.getPropertyValue("flex-grow");
  const shrink = style.flexShrink || style.getPropertyValue("flex-shrink");
  const basis = (style.flexBasis || style.getPropertyValue("flex-basis")).trim();
  if (grow && toPixels(grow) !== 0) fixes.push({ property: "flex-grow", value: "0", oldRawValue: grow });
  if (shrink && toPixels(shrink) !== 0) fixes.push({ property: "flex-shrink", value: "0", oldRawValue: shrink });
  if (basis && basis !== "auto" && basis !== "content") fixes.push({ property: "flex-basis", value: "auto", oldRawValue: basis });
  return fixes;
}

function axisPlan(element: HTMLElement, property: SizeProperty): AxisPlan {
  const style = getElementComputedStyle(element);
  const rect = toRect(element.getBoundingClientRect());
  const onScreen = property === "width" ? rect.width : rect.height;
  const scale = layoutScale(element, property, onScreen);
  const startBorderBox = onScreen / scale;
  const boxOffset = style.boxSizing === "border-box"
    ? 0
    : property === "width"
      ? toPixels(style.paddingLeft) + toPixels(style.paddingRight) + toPixels(style.borderLeftWidth) + toPixels(style.borderRightWidth)
      : toPixels(style.paddingTop) + toPixels(style.paddingBottom) + toPixels(style.borderTopWidth) + toPixels(style.borderBottomWidth);
  return {
    property,
    dragAxis: property === "width" ? "x" : "y",
    startBorderBox,
    scale,
    boxOffset,
    startValue: Math.max(0, Math.round(startBorderBox - boxOffset)),
    flexFixes: flexFixes(element, property),
  };
}

export function planResize(element: HTMLElement, handle: ResizeHandle): ResizePlan {
  const edges = getCanvasResizeEdges(handle);
  return {
    element,
    handle,
    width: edges.horizontal ? axisPlan(element, "width") : null,
    height: edges.vertical ? axisPlan(element, "height") : null,
  };
}

function axisValue(axis: AxisPlan, start: Point, point: Point, shiftKey: boolean): number {
  const delta = (axis.dragAxis === "x" ? point.x - start.x : point.y - start.y) / axis.scale;
  let borderBox = axis.startBorderBox + delta;
  if (shiftKey) borderBox = Math.round(borderBox / SHIFT_STEP) * SHIFT_STEP;
  return Math.max(0, Math.round(borderBox - axis.boxOffset));
}

export function resizeValuesForDrag(plan: ResizePlan, start: Point, point: Point, shiftKey = false): ResizeSize {
  return {
    width: plan.width ? axisValue(plan.width, start, point, shiftKey) : null,
    height: plan.height ? axisValue(plan.height, start, point, shiftKey) : null,
  };
}

function plannedAxes(plan: ResizePlan, size: ResizeSize = { width: null, height: null }): Array<[AxisPlan, number | null]> {
  return [plan.width, plan.height].flatMap((axis): Array<[AxisPlan, number | null]> => axis
    ? [[axis, axis.property === "width" ? size.width : size.height]]
    : []);
}

export function resizePreviewProperties(plan: ResizePlan): string[] {
  return plannedAxes(plan).flatMap(([axis]) => [axis.property, ...axis.flexFixes.map((fix) => fix.property)]);
}

export function resizePreviewDeclarations(plan: ResizePlan, size: ResizeSize): Array<{ property: string; value: string }> {
  return plannedAxes(plan, size).flatMap(([axis, value]) => value === null ? [] : [
    { property: axis.property, value: `${value}px` },
    ...axis.flexFixes.map((fix) => ({ property: fix.property, value: fix.value })),
  ]);
}

function renderedAxisValue(axis: AxisPlan, want: number | null, actualBorderBox: number): number | null {
  if (want === null) return null;
  const actual = Math.max(0, actualBorderBox / axis.scale - axis.boxOffset);
  return Math.abs(actual - want) < EPSILON ? want : Math.round(actual);
}

export function renderedResizeValues(plan: ResizePlan, requested: ResizeSize): ResizeSize {
  const rect = toRect(plan.element.getBoundingClientRect());
  return {
    width: plan.width ? renderedAxisValue(plan.width, requested.width, rect.width) : null,
    height: plan.height ? renderedAxisValue(plan.height, requested.height, rect.height) : null,
  };
}

export function resizeCommitDeclarations(plan: ResizePlan, size: ResizeSize): StyleDeclaration[] {
  return plannedAxes(plan, size).flatMap(([axis, value]): StyleDeclaration[] => value === null || value === axis.startValue ? [] : [
    { property: axis.property, value: `${value}px`, oldRawValue: `${axis.startValue}px` },
    ...axis.flexFixes,
  ]);
}
