import type { PageHoldMode } from "./pageHold.ts";
import { isDocumentProjectionReport } from "../projection/renderedInstance.ts";
import { isTextProjectionReport } from "../projection/textProjection.ts";
import { isStructuralProjectionReport } from "../projection/structuralProjectionBoundary.ts";
import { isComponentFramework, type ComponentOverride } from "../componentSemantics/types.ts";
import type { RenderedInstanceOverride } from "../changes/editModel.ts";
import type { NudgeUiRuntimeConfig } from "../runtime/runtimeConfig.ts";
import type { SpacingDescriptor } from "../overlay/spacingGestures.ts";
import type { ResizeHandle } from "../overlay/resizeGestures.ts";
import type { RendererCursor } from "../ui/customCursors.ts";
import type { DebugViewState } from "./debugView.ts";

// Bumped on every message-shape change; the controller and renderer must agree exactly.
export const PROTOCOL_VERSION = 29;

export interface FrameMessage {
  type: string;
  protocolVersion: number;
}

export interface RendererHelloMessage extends FrameMessage {
  type: "renderer-hello";
}

export interface FrameIdentity {
  projectId: string;
  workspaceId: string;
  cardId: string;
}

export interface ParentReadyMessage extends FrameMessage {
  type: "parent-ready";
  projectId: string;
  workspaceId: string;
  cardId: string;
}

export interface RendererMessage extends FrameMessage, FrameIdentity {}

export interface FrameReadyMessage extends RendererMessage {
  type: "frame-ready";
  url: string;
  title: string;
  runtime: NudgeUiRuntimeConfig;
}

export interface FrameRuntimeMessage extends RendererMessage {
  type: "frame-runtime";
  runtime: NudgeUiRuntimeConfig;
}

export interface FrameMetadataMessage extends RendererMessage {
  type: "frame-metadata";
  url?: string;
  title?: string;
}

export interface FrameLoadError extends RendererMessage {
  type: "frame-error";
  message: string;
}

export interface ReplaceStylesMessage extends FrameMessage {
  type: "replace-styles";
  projectId: string;
  workspaceId: string;
  cardId: string;
  css: string;
  revision: number;
  instanceOverrides: RenderedInstanceOverride[];
  structuralChanges: import("../projection/structuralProjection.ts").StructuralChange[];
  textContentChanges: import("../changes/types.ts").TextContentChangeRecord[];
  componentOverrides: ComponentOverride[];
  runtimeIdentities?: import("../runtime/runtimeIdentityClaims.ts").RuntimeIdentityClaim[];
  /** Source positions that moved since the last projection, as old and new pairs. */
  sourceMoves?: [string, string][];
}

export interface ProjectionAppliedMessage extends RendererMessage {
  type: "projection-applied";
  revision: number;
}

export interface StructuralProjectionReportMessage extends RendererMessage {
  type: "structural-projection-report";
  revision: number;
  reports: import("../projection/structuralProjection.ts").StructuralProjectionReport[];
}

export interface RenderedInstanceProjectionReportMessage extends RendererMessage {
  type: "rendered-instance-projection-report";
  revision: number;
  reports: import("../projection/renderedInstance.ts").DocumentProjectionReport[];
}

export interface TextProjectionReportMessage extends RendererMessage {
  type: "text-projection-report";
  revision: number;
  reports: import("../projection/textProjection.ts").TextProjectionReport[];
}

export interface NavigationIntentMessage extends RendererMessage {
  type: "navigation-intent";
  url: string;
}

export interface LinkPreviewMessage extends RendererMessage {
  type: "link-preview";
  url: string | null;
  rect: { left: number; top: number; width: number; height: number } | null;
  point?: { x: number; y: number } | null;
}

export interface LinkPreviewStateMessage extends RendererMessage {
  type: "link-preview-state";
  enabled: boolean;
}

export interface ElementHoverMessage extends RendererMessage {
  type: "element-hover";
  cid: string;
  selector: string;
  src: string;
  elementId: string;
  rect: { left: number; top: number; width: number; height: number } | null;
  margins: { top: number; right: number; bottom: number; left: number } | null;
  borders: { top: number; right: number; bottom: number; left: number } | null;
  point?: { x: number; y: number } | null;
  spacing?: SpacingDescriptor | null;
  hoverSpacing?: SpacingDescriptor | null;
}

export interface ElementMeasureStateMessage extends RendererMessage {
  type: "element-measure-state";
  altKey: boolean;
  pointerOverPage: boolean;
}

export interface ElementClickMessage extends RendererMessage {
  type: "element-click";
  cid: string;
  selector: string;
  src: string;
  elementId: string;
  file: string;
  line: number;
  component: string;
  additive?: boolean;
}

export interface InlineTextIntentMessage extends RendererMessage {
  type: "inline-text-intent";
  intent: "pointer-down" | "double-click";
  cid: string;
  src: string;
  elementId: string;
  point: { x: number; y: number };
  clickCount?: number;
  emptyProjectionId?: string;
}

export interface ElementDeselectMessage extends RendererMessage {
  type: "element-deselect";
}

export interface ElementDragStartMessage extends RendererMessage {
  type: "element-drag-start";
  cid: string;
  src: string;
  elementId: string;
  point: { x: number; y: number };
  startPoint?: { x: number; y: number };
  spacing?: SpacingDescriptor | null;
  shiftKey?: boolean;
  resize?: ResizeHandle | null;
}

export interface ElementDragMoveMessage extends RendererMessage {
  type: "element-drag-move";
  point: { x: number; y: number };
  shiftKey?: boolean;
}

export interface ElementDragEndMessage extends RendererMessage {
  type: "element-drag-end";
  point: { x: number; y: number };
  shiftKey?: boolean;
  cancelled?: boolean;
}

export interface ElementDeleteMessage extends RendererMessage {
  type: "element-delete";
  cid: string;
  src: string;
  elementId: string;
}

export interface ElementNudgeMessage extends RendererMessage {
  type: "element-nudge";
  cid: string;
  src: string;
  elementId: string;
  key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";
}

export interface HistoryRequestMessage extends RendererMessage {
  type: "history-request";
  action: "undo" | "redo";
}

export interface WrapRequestMessage extends RendererMessage {
  type: "wrap-request";
}

export interface InspectorToggleRequestMessage extends RendererMessage {
  type: "inspector-toggle-request";
}

export interface InspectorOpenRequestMessage extends RendererMessage {
  type: "inspector-open-request";
}

export type KeyboardShortcutCode = "Backslash" | "Escape" | "KeyV" | "KeyC" | "KeyP" | "KeyD" | "KeyO" | "KeyX" | "KeyS";
export type KeyboardShortcutPhase = "keydown" | "keyup";

export interface KeyboardShortcutMessage extends RendererMessage {
  type: "keyboard-shortcut";
  phase: KeyboardShortcutPhase;
  code: KeyboardShortcutCode;
}

export interface PanStartMessage extends RendererMessage {
  type: "pan-start";
  point: { x: number; y: number };
}

export interface PanMoveMessage extends RendererMessage {
  type: "pan-move";
  point: { x: number; y: number };
}

export interface PanEndMessage extends RendererMessage {
  type: "pan-end";
}

export interface PanModifierMessage extends RendererMessage {
  type: "pan-modifier";
  spaceHeld: boolean;
}

export interface ResizeTargetMessage extends RendererMessage {
  type: "resize-target";
  target: { elementId: string; cid: string; src: string } | null;
  handleSize?: number;
}

export interface MeasureModifierMessage extends RendererMessage {
  type: "measure-modifier";
  altKey: boolean;
}

export interface BoardGestureStateMessage extends RendererMessage {
  type: "board-gesture-state";
  enabled: boolean;
  panScroll?: boolean;
  spacePan?: boolean;
  zoom?: boolean;
}

export interface ZoomMessage extends RendererMessage {
  type: "zoom";
  deltaY: number;
  point: { x: number; y: number };
}

export interface ZoomStepMessage extends RendererMessage {
  type: "zoom-step";
  direction: -1 | 1;
}

export interface WheelPanMessage extends RendererMessage {
  type: "wheel-pan";
  deltaX: number;
  deltaY: number;
}

export interface AppInteractionModifierMessage extends RendererMessage {
  type: "app-interaction-modifier";
  held: boolean;
}

export interface InspectorInteractionStateMessage extends RendererMessage {
  type: "inspector-interaction-state";
  open: boolean;
  interactionsEnabled: boolean;
  cursor: RendererCursor;
  commentCursor?: string;
}

export interface PageHoldStateMessage extends RendererMessage {
  type: "page-hold-state";
  mode: PageHoldMode;
}

/** Whether the endless animations of the page hold still. */
export interface PageRestStateMessage extends RendererMessage {
  type: "page-rest-state";
  resting: boolean;
}

export interface DebugViewStateMessage extends RendererMessage {
  type: "debug-view-state";
  state: DebugViewState;
}

export interface AnimationReplayMessage extends RendererMessage {
  type: "animation-replay";
}

export interface DebugViewPhaseMessage extends RendererMessage {
  type: "debug-view-phase";
  exploded: boolean;
}

export type RendererToControllerMessage =
  | RendererHelloMessage
  | FrameReadyMessage
  | FrameRuntimeMessage
  | FrameMetadataMessage
  | FrameLoadError
  | ProjectionAppliedMessage
  | StructuralProjectionReportMessage
  | RenderedInstanceProjectionReportMessage
  | TextProjectionReportMessage
  | NavigationIntentMessage
  | LinkPreviewMessage
  | ElementHoverMessage
  | ElementMeasureStateMessage
  | ElementClickMessage
  | InlineTextIntentMessage
  | ElementDeselectMessage
  | ElementDragStartMessage
  | ElementDragMoveMessage
  | ElementDragEndMessage
  | ElementDeleteMessage
  | ElementNudgeMessage
  | HistoryRequestMessage
  | WrapRequestMessage
  | InspectorToggleRequestMessage
  | InspectorOpenRequestMessage
  | KeyboardShortcutMessage
  | PanStartMessage
  | PanMoveMessage
  | PanEndMessage
  | PanModifierMessage
  | ZoomMessage
  | ZoomStepMessage
  | WheelPanMessage
  | AppInteractionModifierMessage
  | DebugViewPhaseMessage;

export type ControllerToRendererMessage =
  | ParentReadyMessage
  | ReplaceStylesMessage
  | LinkPreviewStateMessage
  | PanModifierMessage
  | MeasureModifierMessage
  | ResizeTargetMessage
  | BoardGestureStateMessage
  | InspectorInteractionStateMessage
  | PageHoldStateMessage
  | PageRestStateMessage
  | DebugViewStateMessage
  | AnimationReplayMessage;

interface MessageSchema {
  readonly fields: readonly string[] | null;
  readonly validate?: (value: ProtocolObject) => boolean;
}

const ENVELOPE_KEYS = ["type", "protocolVersion", "projectId", "workspaceId", "cardId"] as const;

function isRevision(value: ProtocolObject): boolean {
  const revision = ownValue(value, "revision");
  return typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0;
}

function isReportList(value: ProtocolObject, check: (candidate: unknown) => boolean): boolean {
  const reports = ownValue(value, "reports");
  return Array.isArray(reports) && reports.every(check);
}

/** One entry per renderer message; adding a message requires a type and an entry here, enforced by `satisfies`. */
const RENDERER_SCHEMAS = {
  "renderer-hello": { fields: null },
  "frame-ready": { fields: null },
  "frame-runtime": { fields: null },
  "frame-metadata": { fields: null },
  "frame-error": { fields: null },
  "projection-applied": { fields: ["revision"], validate: isRevision },
  "structural-projection-report": {
    fields: ["revision", "reports"],
    validate: (value) => isRevision(value) && isReportList(value, isStructuralProjectionReport),
  },
  "rendered-instance-projection-report": {
    fields: ["revision", "reports"],
    validate: (value) => isRevision(value) && isReportList(value, isDocumentProjectionReport),
  },
  "text-projection-report": {
    fields: ["revision", "reports"],
    validate: (value) => isRevision(value) && isReportList(value, isTextProjectionReport),
  },
  "navigation-intent": { fields: null },
  "link-preview": { fields: null },
  "element-hover": { fields: null },
  "element-measure-state": { fields: null },
  "element-click": {
    fields: ["cid", "selector", "src", "elementId", "file", "line", "component", "additive"],
    validate: (value) => {
      const line = ownValue(value, "line");
      const additive = ownValue(value, "additive");
      return typeof ownValue(value, "cid") === "string"
        && typeof ownValue(value, "selector") === "string"
        && typeof ownValue(value, "src") === "string"
        && typeof ownValue(value, "elementId") === "string"
        && typeof ownValue(value, "file") === "string"
        && typeof line === "number" && Number.isSafeInteger(line) && line >= 0
        && typeof ownValue(value, "component") === "string"
        && (additive === undefined || typeof additive === "boolean");
    },
  },
  "inline-text-intent": {
    fields: ["intent", "cid", "src", "elementId", "point", "clickCount", "emptyProjectionId"],
    validate: (value) => {
      const intent = ownValue(value, "intent");
      const point = ownValue(value, "point");
      const clickCount = ownValue(value, "clickCount");
      const emptyProjectionId = ownValue(value, "emptyProjectionId");
      return (intent === "pointer-down" || intent === "double-click")
        && typeof ownValue(value, "cid") === "string"
        && typeof ownValue(value, "src") === "string"
        && typeof ownValue(value, "elementId") === "string"
        && isProtocolObject(point)
        && hasOnlyKeys(point, ["x", "y"])
        && typeof ownValue(point, "x") === "number" && Number.isFinite(ownValue(point, "x"))
        && typeof ownValue(point, "y") === "number" && Number.isFinite(ownValue(point, "y"))
        && (clickCount === undefined || (typeof clickCount === "number" && Number.isSafeInteger(clickCount) && clickCount >= 0))
        && (emptyProjectionId === undefined || typeof emptyProjectionId === "string");
    },
  },
  "element-deselect": { fields: null },
  "element-drag-start": { fields: null },
  "element-drag-move": { fields: null },
  "element-drag-end": { fields: null },
  "element-delete": { fields: null },
  "element-nudge": { fields: null },
  "history-request": { fields: null },
  "wrap-request": { fields: null },
  "inspector-toggle-request": { fields: null },
  "inspector-open-request": { fields: null },
  "keyboard-shortcut": {
    fields: ["phase", "code"],
    validate: (value) => (ownValue(value, "phase") === "keydown" || ownValue(value, "phase") === "keyup")
      && isKeyboardShortcutCode(ownValue(value, "code")),
  },
  "pan-start": { fields: null },
  "pan-move": { fields: null },
  "pan-end": { fields: null },
  "pan-modifier": { fields: null },
  "zoom": { fields: null },
  "zoom-step": {
    fields: ["direction"],
    validate: (value) => ownValue(value, "direction") === 1 || ownValue(value, "direction") === -1,
  },
  "wheel-pan": { fields: null },
  "app-interaction-modifier": { fields: null },
  "debug-view-phase": {
    fields: ["exploded"],
    validate: (value) => typeof ownValue(value, "exploded") === "boolean",
  },
} satisfies Record<RendererToControllerMessage["type"], MessageSchema>;

export function isRendererMessageType(type: unknown): type is RendererToControllerMessage["type"] {
  return typeof type === "string" && Object.hasOwn(RENDERER_SCHEMAS, type);
}

function isMessageOfType<K extends RendererToControllerMessage["type"]>(
  value: unknown,
  identity: FrameIdentity,
  type: K,
): value is Extract<RendererToControllerMessage, { type: K }> {
  if (!isRendererMessageFor(value, identity) || !isProtocolObject(value)) return false;
  if (ownValue(value, "type") !== type) return false;
  const schema: MessageSchema = RENDERER_SCHEMAS[type];
  if (schema.fields && !hasOnlyKeys(value, [...ENVELOPE_KEYS, ...schema.fields])) return false;
  return schema.validate === undefined || schema.validate(value);
}

export type FrameProtocolMessage =
  | ParentReadyMessage
  | RendererHelloMessage
  | FrameReadyMessage
  | FrameRuntimeMessage
  | FrameMetadataMessage
  | FrameLoadError
  | ReplaceStylesMessage
  | ProjectionAppliedMessage
  | StructuralProjectionReportMessage
  | RenderedInstanceProjectionReportMessage
  | TextProjectionReportMessage
  | NavigationIntentMessage
  | LinkPreviewMessage
  | LinkPreviewStateMessage
  | ElementHoverMessage
  | ElementMeasureStateMessage
  | ElementClickMessage
  | InlineTextIntentMessage
  | ElementDeselectMessage
  | ElementDragStartMessage
  | ElementDragMoveMessage
  | ElementDragEndMessage
  | ElementDeleteMessage
  | ElementNudgeMessage
  | HistoryRequestMessage
  | WrapRequestMessage
  | InspectorToggleRequestMessage
  | InspectorOpenRequestMessage
  | KeyboardShortcutMessage
  | PanStartMessage
  | PanMoveMessage
  | PanEndMessage
  | PanModifierMessage
  | MeasureModifierMessage
  | ResizeTargetMessage
  | BoardGestureStateMessage
  | ZoomMessage
  | ZoomStepMessage
  | WheelPanMessage
  | AppInteractionModifierMessage
  | InspectorInteractionStateMessage
  | PageHoldStateMessage
  | PageRestStateMessage
  | DebugViewPhaseMessage
  | DebugViewStateMessage
  | AnimationReplayMessage;

let rendererIdentity: FrameIdentity | null = null;

export function setRendererIdentity(identity: FrameIdentity): void {
  rendererIdentity = identity;
}

export function clearRendererIdentity(expected?: FrameIdentity): void {
  if (expected === undefined || rendererIdentity === expected) rendererIdentity = null;
}

export function getRendererIdentity(): FrameIdentity | null {
  return rendererIdentity;
}

export function isRendererMessageFor(
  value: unknown,
  identity: FrameIdentity,
): value is RendererMessage {
  if (!value || typeof value !== "object") return false;
  const message = value as Partial<RendererMessage>;
  return message.protocolVersion === PROTOCOL_VERSION
    && message.projectId === identity.projectId
    && message.workspaceId === identity.workspaceId
    && message.cardId === identity.cardId;
}

export function isKeyboardShortcutCode(value: unknown): value is KeyboardShortcutCode {
  return value === "Backslash"
    || value === "Escape"
    || value === "KeyV"
    || value === "KeyC"
    || value === "KeyP"
    || value === "KeyD"
    || value === "KeyO"
    || value === "KeyX"
    || value === "KeyS";
}

export function isKeyboardShortcutMessage(
  value: unknown,
  identity: FrameIdentity,
): value is KeyboardShortcutMessage {
  return isMessageOfType(value, identity, "keyboard-shortcut");
}

export function isDebugViewPhaseMessage(
  value: unknown,
  identity: FrameIdentity,
): value is DebugViewPhaseMessage {
  return isMessageOfType(value, identity, "debug-view-phase");
}

export function isElementClickMessage(
  value: unknown,
  identity: FrameIdentity,
): value is ElementClickMessage {
  return isMessageOfType(value, identity, "element-click");
}

export function isInlineTextIntentMessage(
  value: unknown,
  identity: FrameIdentity,
): value is InlineTextIntentMessage {
  return isMessageOfType(value, identity, "inline-text-intent");
}

export function isStructuralProjectionReportMessage(
  value: unknown,
  identity: FrameIdentity,
): value is StructuralProjectionReportMessage {
  return isMessageOfType(value, identity, "structural-projection-report");
}

export function isRenderedInstanceProjectionReportMessage(
  value: unknown,
  identity: FrameIdentity,
): value is RenderedInstanceProjectionReportMessage {
  return isMessageOfType(value, identity, "rendered-instance-projection-report");
}

export function isTextProjectionReportMessage(
  value: unknown,
  identity: FrameIdentity,
): value is TextProjectionReportMessage {
  return isMessageOfType(value, identity, "text-projection-report");
}

export function isProjectionAppliedMessage(
  value: unknown,
  identity: FrameIdentity,
): value is ProjectionAppliedMessage {
  return isMessageOfType(value, identity, "projection-applied");
}

export function isComponentOverrideList(value: unknown): value is ComponentOverride[] {
  if (!Array.isArray(value)) return false;
  return value.every((candidate) => {
    if (!isProtocolObject(candidate)
      || !hasOnlyKeys(candidate, ["framework", "callsiteId", "prop", "value"])) return false;
    const framework = ownValue(candidate, "framework");
    const callsiteId = ownValue(candidate, "callsiteId");
    const prop = ownValue(candidate, "prop");
    const overrideValue = ownValue(candidate, "value");
    return typeof framework === "string" && isComponentFramework(framework)
      && typeof callsiteId === "string" && callsiteId.length > 0
      && typeof prop === "string" && prop.length > 0
      && (typeof overrideValue === "string"
        || typeof overrideValue === "number" && Number.isFinite(overrideValue)
        || typeof overrideValue === "boolean");
  });
}

type ProtocolObject = Readonly<Record<string, unknown>>;

function isProtocolObject(value: unknown): value is ProtocolObject {
  return typeof value === "object" && value !== null;
}

function ownValue(value: ProtocolObject, key: string): unknown {
  return value[key];
}

function hasOnlyKeys(value: ProtocolObject, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

export function sendToParent(msg: FrameProtocolMessage): void {
  window.parent.postMessage(msg, window.location.origin);
}
