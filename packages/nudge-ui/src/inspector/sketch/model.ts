export const SKETCH_LIMITS = {
  strokes: 500,
  points: 20_000,
  text: 500,
} as const;

export const SKETCH_STROKE_WIDTH = 6;
export const SKETCH_RECTANGLE_STROKE_WIDTH = 4;
export const SKETCH_RECTANGLE_FILL_OPACITY = 0.1;
export const SKETCH_TEXT_PADDING_EM = 0.35;
export const SKETCH_TEXT_FONT_SIZE = 18;
export const SKETCH_TEXT_FONT_FAMILY = "system-ui, -apple-system, sans-serif";
export const SKETCH_TEXT_FONT_WEIGHT = 500;
export const SKETCH_TEXT_LINE_HEIGHT = 1.25;
export const SKETCH_TEXT_MIN_FONT_SIZE = 8;
export const SKETCH_TEXT_MAX_FONT_SIZE = 512;
export const SKETCH_STROKE_COLOR = "#ff2600";
export const SKETCH_ACCENT_COLOR = "#0096ff";
export const SKETCH_PEN_COLORS = [
  { id: "red", name: "Red", value: SKETCH_STROKE_COLOR },
  { id: "orange", name: "Orange", value: "#ff8a00" },
  { id: "blue", name: "Blue", value: "#0096ff" },
  { id: "black", name: "Black", value: "#242424" },
  { id: "yellow", name: "Yellow", value: "#ffc800" },
  { id: "green", name: "Green", value: "#1fc85a" },
] as const;
export type SketchPenColor = (typeof SKETCH_PEN_COLORS)[number];

export interface SketchPoint {
  readonly x: number;
  readonly y: number;
}

export type SketchStrokeColor = SketchPenColor["value"];

export type SketchStrokeKind = "freehand" | "rectangle" | "ellipse" | "arrow" | "text";

export function isSketchShapeKind(kind: SketchStrokeKind): kind is "rectangle" | "ellipse" | "arrow" {
  return kind === "rectangle" || kind === "ellipse" || kind === "arrow";
}

export interface SketchStroke {
  readonly id: string;
  readonly kind: SketchStrokeKind;
  readonly width: number;
  readonly color: SketchStrokeColor;
  readonly points: readonly SketchPoint[];
  readonly rotation?: number;
  readonly text?: string;
  readonly fontSize?: number;
}
