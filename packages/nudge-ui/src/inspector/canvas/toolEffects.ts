import type { CanvasInteractionTool } from "./keyboardShortcuts.ts";
import { DEBUG_VIEW_OFF, type DebugViewState } from "./debugView.ts";
import type { CanvasPresentation } from "./viewStore.ts";
import type { RendererCursor } from "../ui/customCursors.ts";

export type BoardPointerState = "idle" | "grabbable" | "grabbing";

export type BoardCursorKind = "grabbing" | "pan" | "comment" | "design" | null;

export interface CanvasToolInput {
  readonly tool: CanvasInteractionTool;
  readonly outlines: boolean;
  readonly explode: boolean;
  readonly spacing: boolean;
  readonly animationSpeed: number;
  readonly presentation: CanvasPresentation;
  readonly layoutTransitioning: boolean;
  readonly sketchActive: boolean;
  readonly temporaryAppInteraction: boolean;
  readonly pointer: BoardPointerState;
}

export interface CanvasToolEffects {
  readonly tool: CanvasInteractionTool;
  readonly appInteractive: boolean;
  readonly inspectionBarActive: boolean;
  readonly debugView: DebugViewState;
  readonly rendererInteractionsEnabled: boolean;
  readonly rendererCursor: RendererCursor;
  readonly boardCursor: BoardCursorKind;
  readonly linksOpenInCards: boolean;
  readonly commentToolActive: boolean;
}

function debugViewState(input: CanvasToolInput): DebugViewState {
  if (input.tool !== "debug") return DEBUG_VIEW_OFF;
  return { outlines: input.outlines, xray: input.explode, spacing: input.spacing, animationSpeed: input.animationSpeed };
}

function boardCursor(tool: CanvasInteractionTool, pointer: BoardPointerState): BoardCursorKind {
  if (pointer === "grabbing") return "grabbing";
  if (pointer === "grabbable") return "pan";
  if (tool === "comment") return "comment";
  if (tool === "design") return "design";
  return null;
}

export function canvasToolEffects(input: CanvasToolInput): CanvasToolEffects {
  const tool = input.temporaryAppInteraction ? "select" : input.tool;
  const inspectionSelects = tool === "debug" && (input.outlines || input.spacing || input.explode);
  const appInteractive = tool === "select" || (tool === "debug" && !inspectionSelects);
  return {
    tool,
    appInteractive,
    inspectionBarActive: input.tool === "debug",
    debugView: debugViewState(input),
    rendererInteractionsEnabled: !appInteractive && !input.layoutTransitioning && !input.sketchActive,
    rendererCursor: tool === "comment" ? "comment" : "design",
    boardCursor: boardCursor(tool, input.pointer),
    linksOpenInCards: appInteractive && input.presentation === "canvas",
    commentToolActive: tool === "comment",
  };
}
