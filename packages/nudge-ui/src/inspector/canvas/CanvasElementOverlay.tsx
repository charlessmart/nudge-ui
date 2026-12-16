import type { CanvasFrame } from "./canvasFrame.ts";
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type ReactElement } from "react";
import { isElementClickMessage, isInlineTextIntentMessage } from "./frameProtocol.ts";
import { useCanvasCards } from "./canvasStore.ts";
import {
  useBoardCamera,
  useCanvasPresentation,
  useCanvasPresentationTransitioning,
  useCanvasLayoutTransitioning,
  getCanvasLayoutTransitioning,
  useTemporaryAppInteraction,
} from "./viewStore.ts";
import { handleElementClick } from "./rendererSelectionProxy.ts";
import { getSelectedElements, useSelectedElement, useSelectedElements } from "../selection/selectionStore.ts";
import {
  readBorderWidths,
  toRect,
  type BorderWidths,
  type Rect,
} from "../overlay/overlayGeometry.ts";
import overlayStyles from "./CanvasElementOverlay.css?inline";
import { deleteElement, moveElement, nudgeElement } from "../overlay/structuralGestures.ts";
import { startDragPreview, type DragPreview } from "../overlay/dragPreview.ts";
import { shake } from "../ui/shake.ts";
import { showToast } from "../ui/Toast.tsx";
import { wrapSelectedElements } from "../overlay/wrapSelection.ts";
import { changeKey } from "../changes/model.ts";
import { getActiveDraftChanges, redo, subscribeActiveDraftChanges, undo } from "../drafts/store.ts";
import type { ElementChangeRecord } from "../changes/types.ts";
import { resolveSelectionFromElement } from "../selection/resolveSelection.ts";
import { setSelectedElement } from "../selection/selectionStore.ts";
import { clearDropGuide, showDropGuide, useDropGuide, type DropGuide } from "../overlay/dropGuide.ts";
import { DropGuideOverlay, type ViewportDropGuide } from "../overlay/DropGuideOverlay.tsx";
import { SelectionLabel } from "../overlay/SelectionLabel.tsx";
import { getMeasurementGeometry } from "../overlay/measurementGeometry.ts";
import { getElementComputedStyle } from "../runtime/domRealm.ts";
import { MeasurementGuideOverlay } from "../overlay/MeasurementGuideOverlay.tsx";
import { useFrameExploded } from "./frameViewState.ts";
import { findCanvasCardIdByDocument, findCanvasFrameByDocument, getRegisteredFrames } from "./projection.ts";
import {
  connectFrame,
  measureFrameViewport,
  toViewportPoint,
  toViewportRect,
  type ControllerMessageBody,
  type FrameViewport,
} from "./frameConnection.ts";
import { RENDERER_ELEMENT_ID_ATTR } from "./rendererCidIndex.ts";
import { observeSelectedGeometry } from "../overlay/selectedGeometry.ts";
import { getEditScope, sourceSiteSelector } from "../selection/editScope.ts";
import { useComponentProps } from "../componentSemantics/ComponentPropsSection.tsx";
import { variantScopeSelector, type VariantScope } from "../componentSemantics/variantMarkers.ts";
import { useActiveVariantScope } from "../shell/variantScopeState.ts";
import { handleInlineTextEditIntent, useInlineTextSession } from "../inline-text/inlineTextEditor.ts";
import { setInspectorOpen, toggleInspector } from "../shell/openStore.ts";
import { EMPTY_TEXT_PROJECTION_ATTR } from "../projection/textProjection.ts";
import { subscribeCanvasRendererMessages } from "./rendererMessageRouter.ts";
import { setStyles } from "../tokens/editActions.ts";
import {
  getSpacingAffordanceAtPoint,
  getSpacingAffordanceForDescriptor,
  getSpacingHoverAtPoint,
  SPACING_GUIDE_HANDLE_LENGTH,
  spacingValueCss,
  spacingSnapOffset,
  spacingValueForDrag,
  type SpacingAffordance,
  type SpacingDescriptor,
} from "../overlay/spacingGestures.ts";
import { beginLayoutPreview, endLayoutPreview } from "../styleEditors/layoutPreviewState.ts";
import {
  isResizable,
  isResizeHandle,
  planResize,
  RESIZE_HANDLE_SIZE,
  renderedResizeValues,
  resizeCommitDeclarations,
  resizePreviewDeclarations,
  resizePreviewProperties,
  resizeValuesForDrag,
  visibleResizeHandles,
  type ResizePlan,
  type ResizeSize,
} from "../overlay/resizeGestures.ts";
import { InspectorStyle } from "../ui/InspectorStyle.tsx";

interface ElementIdentity {
  elementId: string;
}

interface FrameOverlayState {
  iframe: CanvasFrame;
  identity: ElementIdentity;
  rect: Rect;
  borders: BorderWidths;
  cardId: string;
  spacing: SpacingDescriptor | null;
  spacingGuides: Rect[];
  spacingAreas: Rect[];
  spacingHandleBadge: { point: { x: number; y: number }; value: number } | null;
  /** The hovered element shares its source site with other rendered elements. */
  linked: boolean;
}

interface FrameMeasureState {
  iframe: CanvasFrame;
  altKey: boolean;
  pointerOverPage: boolean;
}

interface CanvasDragState {
  iframe: CanvasFrame;
  element: HTMLElement;
  /** Lifts the element out of the page and reflows it around the drop while the pointer moves. */
  preview: DragPreview;
}

function endElementDrag(ref: { current: CanvasDragState | null }): void {
  ref.current?.preview.dispose();
  ref.current = null;
}

interface CanvasSpacingDragState {
  iframe: CanvasFrame;
  element: HTMLElement;
  affordance: SpacingAffordance;
  start: { x: number; y: number };
  startValue: number;
  currentValue: number;
  originalInlineValue: string;
  originalInlinePriority: string;
}

interface CanvasSpacingBadgeState {
  iframe: CanvasFrame;
  point: { x: number; y: number };
  value: number;
  /** Shift is snapping to 8px steps: the badge rides the snapped handle instead of the raw pointer. */
  snapping: boolean;
}

interface ResizeTarget {
  iframe: CanvasFrame;
  element: { elementId: string; cid: string; src: string };
  /** The drawn handle's side in the frame's px. */
  handleSize: number;
}

function resizeTargetMessage(target: ResizeTarget | null): Extract<ControllerMessageBody, { type: "resize-target" }> {
  return target
    ? { type: "resize-target", target: target.element, handleSize: target.handleSize }
    : { type: "resize-target", target: null };
}

/** Only the frames whose target changes hear about it, rather than every card in the workspace. */
function postResizeTarget(iframe: CanvasFrame, target: ResizeTarget | null): void {
  for (const [cardId, candidate] of getRegisteredFrames()) {
    if (candidate === iframe) connectFrame(cardId, iframe).post(resizeTargetMessage(target));
  }
}

interface CanvasResizeDragState {
  iframe: CanvasFrame;
  element: HTMLElement;
  plan: ResizePlan;
  start: { x: number; y: number };
  requested: ResizeSize;
  /** Inline values the preview overwrote, per property, so a cancel restores the page's own declarations. */
  originals: Map<string, { value: string; priority: string }>;
}

function startResizeDrag(
  iframe: CanvasFrame,
  element: HTMLElement,
  plan: ResizePlan,
  start: { x: number; y: number },
): CanvasResizeDragState {
  const originals = new Map<string, { value: string; priority: string }>();
  for (const property of resizePreviewProperties(plan)) {
    originals.set(property, {
      value: element.style.getPropertyValue(property),
      priority: element.style.getPropertyPriority(property),
    });
  }
  return { iframe, element, plan, start, requested: { width: null, height: null }, originals };
}

function applyResizePreview(drag: CanvasResizeDragState, size: ResizeSize): void {
  drag.requested = size;
  for (const { property, value } of resizePreviewDeclarations(drag.plan, size)) {
    beginLayoutPreview(drag.element, property);
    drag.element.style.setProperty(property, value);
  }
}

function restoreResizeProperty(drag: CanvasResizeDragState, property: string): void {
  const original = drag.originals.get(property);
  if (original?.value) {
    drag.element.style.setProperty(property, original.value, original.priority);
  } else {
    drag.element.style.removeProperty(property);
  }
  endLayoutPreview(drag.element, property);
}

function restoreResizePreview(drag: CanvasResizeDragState): void {
  for (const property of drag.originals.keys()) restoreResizeProperty(drag, property);
}

function clearResizeDrag(ref: { current: CanvasResizeDragState | null }): void {
  const drag = ref.current;
  ref.current = null;
  if (drag) restoreResizePreview(drag);
}

/** Commits the size the element renders; the committed properties stay inline until the projected rule lands. */
function commitResizeDrag(drag: CanvasResizeDragState, pending: PendingSpacingCommit[]): void {
  const rendered = renderedResizeValues(drag.plan, drag.requested);
  const declarations = resizeCommitDeclarations(drag.plan, rendered);
  if (declarations.length === 0) {
    restoreResizePreview(drag);
    return;
  }
  applyResizePreview(drag, rendered);
  const committed = new Map(declarations.map((declaration) => [declaration.property, declaration.value]));
  for (const property of drag.originals.keys()) {
    if (!committed.has(property)) restoreResizeProperty(drag, property);
  }
  const records = setStyles(drag.element, declarations);
  if (records.length === 0) {
    restoreResizePreview(drag);
    showToast({ tone: "error", title: "Couldn't resize this element", description: "Try the resize again." });
    return;
  }
  const keys = records.map((record) => changeKey(record));
  for (const [property, committedValue] of committed) {
    const original = drag.originals.get(property);
    pushPendingSpacingCommit(pending, {
      iframe: drag.iframe,
      element: drag.element,
      property,
      committedValue,
      keys,
      originalInlineValue: original?.value ?? "",
      originalInlinePriority: original?.priority ?? "",
    });
  }
}

/** A committed drag's preview inline, held until the renderer applies the projected rule so the value never flashes. */
interface PendingSpacingCommit {
  iframe: CanvasFrame;
  element: HTMLElement;
  property: string;
  committedValue: string;
  keys: string[];
  originalInlineValue: string;
  originalInlinePriority: string;
}

/** An element that is already the only selection keeps its record; re-resolving can differ only in derived metadata. */
function selectGestureElement(element: HTMLElement): void {
  const current = getSelectedElements();
  if (current.length === 1 && current[0]!.domElement === element) return;
  const selected = resolveSelectionFromElement(element);
  if (selected) setSelectedElement(selected);
}

/** The renderer reports its last clicked element; the layer tree may have since selected another one. */
function singleSelectedRendererElement(element: HTMLElement | null): HTMLElement | null {
  const current = getSelectedElements();
  return current.length === 1 && current[0]!.domElement === element ? element : null;
}

function spacingBadgeForDrag(
  drag: CanvasSpacingDragState,
  point: { x: number; y: number },
  snapping = false,
): CanvasSpacingBadgeState {
  const badgePoint = { x: point.x, y: point.y };
  // The badge rides the snapped handle rather than the pointer, which sits somewhere between two snaps.
  if (snapping) badgePoint[drag.affordance.dragAxis] += spacingSnapOffset(drag.affordance, drag.start, point);
  return { iframe: drag.iframe, point: badgePoint, value: drag.currentValue, snapping };
}

function overlayStyle(rect: Rect): CSSProperties {
  return {
    position: "fixed",
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    pointerEvents: "none",
  };
}

function spacingGuideStyle(rect: Rect): CSSProperties {
  const isHorizontal = rect.width >= rect.height;
  const width = isHorizontal ? Math.min(rect.width, SPACING_GUIDE_HANDLE_LENGTH) : rect.width;
  const height = isHorizontal ? rect.height : Math.min(rect.height, SPACING_GUIDE_HANDLE_LENGTH);

  return overlayStyle({
    left: rect.left + (rect.width - width) / 2,
    top: rect.top + (rect.height - height) / 2,
    width,
    height,
  });
}

function projectGuideToCanvas(guide: DropGuide | null): ViewportDropGuide | null {
  const iframe = findCanvasFrameByDocument(guide?.document);
  if (!guide || !iframe) return null;
  const viewport = measureFrameViewport(iframe);
  return {
    orientation: guide.orientation,
    line: toViewportRect(viewport, guide.line, {
      width: guide.orientation === "horizontal",
      height: guide.orientation === "vertical",
    }),
    target: toViewportRect(viewport, guide.target),
    ...(guide.slot ? { slot: toViewportRect(viewport, guide.slot) } : {}),
  };
}

function spacingDescriptorMatches(
  affordance: SpacingAffordance | null,
  descriptor: SpacingDescriptor | null | undefined,
): boolean {
  return Boolean(affordance
    && descriptor
    && affordance.kind === descriptor.kind
    && affordance.property === descriptor.property
    && affordance.side === descriptor.side);
}

function clearSpacingDrag(ref: { current: CanvasSpacingDragState | null }): void {
  const drag = ref.current;
  ref.current = null;
  if (!drag) return;
  restoreSpacingPreview(drag);
}

/** Returns true when an 8px snap stepped to a new value, so the handle can morph and settle. */
function applySpacingPreview(
  drag: CanvasSpacingDragState,
  point: { x: number; y: number },
  shiftKey = false,
): boolean {
  const value = spacingValueForDrag(drag.affordance, drag.start, point, shiftKey);
  const stepped = shiftKey && value !== drag.currentValue;
  drag.currentValue = value;
  beginLayoutPreview(drag.element, drag.affordance.property);
  drag.element.style.setProperty(drag.affordance.property, spacingValueCss(value));
  return stepped;
}

function restoreSpacingPreview(drag: CanvasSpacingDragState): void {
  if (drag.originalInlineValue) {
    drag.element.style.setProperty(
      drag.affordance.property,
      drag.originalInlineValue,
      drag.originalInlinePriority,
    );
  } else {
    drag.element.style.removeProperty(drag.affordance.property);
  }
  endLayoutPreview(drag.element, drag.affordance.property);
}

/** On a real change the preview inline stays applied; the caller must register a PendingSpacingCommit. */
function commitSpacingDrag(drag: CanvasSpacingDragState): ElementChangeRecord[] {
  if (drag.currentValue === drag.startValue) {
    restoreSpacingPreview(drag);
    return [];
  }
  return setStyles(drag.element, [{
    property: drag.affordance.property,
    value: spacingValueCss(drag.currentValue),
    oldRawValue: spacingValueCss(drag.startValue),
  }]);
}

/** Removes the preview inline once the projected sheet alone reproduces the value; retries on the next acknowledgement. */
function tryReleasePendingSpacingCommit(commit: PendingSpacingCommit): boolean {
  const { element, property, committedValue } = commit;
  if (!element.isConnected) return true;
  element.style.removeProperty(property);
  const computed = getElementComputedStyle(element).getPropertyValue(property).trim();
  if (computed === committedValue) {
    endLayoutPreview(element, property);
    return true;
  }
  element.style.setProperty(property, committedValue);
  return false;
}

function releasePendingSpacingCommits(
  pending: PendingSpacingCommit[],
  iframe: CanvasFrame,
): void {
  if (pending.length === 0) return;
  let write = 0;
  for (const commit of pending) {
    if (commit.iframe !== iframe || !tryReleasePendingSpacingCommit(commit)) {
      pending[write] = commit;
      write += 1;
    }
  }
  pending.length = write;
}

/** Restores a held preview inline whose committed rule was undone, reverted, or cleared. */
function reconcilePendingSpacingCommits(pending: PendingSpacingCommit[]): void {
  if (pending.length === 0) return;
  const survivingKeys = new Set(getActiveDraftChanges().changes.map(changeKey));
  let write = 0;
  for (const commit of pending) {
    if (commit.keys.some((key) => survivingKeys.has(key))) {
      pending[write] = commit;
      write += 1;
      continue;
    }
    const { element, property, originalInlineValue, originalInlinePriority } = commit;
    if (originalInlineValue) {
      element.style.setProperty(property, originalInlineValue, originalInlinePriority);
    } else {
      element.style.removeProperty(property);
    }
    endLayoutPreview(element, property);
  }
  pending.length = write;
}

/** Folds an older unapplied commit for the same element and property into the newest one. */
function pushPendingSpacingCommit(
  pending: PendingSpacingCommit[],
  next: PendingSpacingCommit,
): void {
  const existing = pending.findIndex((commit) => commit.iframe === next.iframe
    && commit.element === next.element
    && commit.property === next.property);
  if (existing === -1) {
    pending.push(next);
    return;
  }
  pending[existing] = {
    ...next,
    originalInlineValue: pending[existing]!.originalInlineValue,
    originalInlinePriority: pending[existing]!.originalInlinePriority,
  };
}

const LINKED_PEER_LIMIT = 200;
/** Frames the follow loop keeps measuring after outlines stop moving, covering the commit that applies a pan. */
const OUTLINE_IDLE_FRAMES = 8;

/** Writes the outline boxes straight to the DOM, so a stale React render cannot win; returns whether any moved. */
function syncOutlinePositions(frame: CanvasFrame, outlines: ReadonlyMap<HTMLElement, HTMLElement>): boolean {
  // Component sheet outlines include instances in other frames, which project through their own frame.
  const viewports = new Map<CanvasFrame, FrameViewport>();
  let moved = false;
  for (const [element, node] of outlines) {
    const owner = findCanvasFrameByDocument(element.ownerDocument) ?? frame;
    let viewport = viewports.get(owner);
    if (!viewport) viewports.set(owner, viewport = measureFrameViewport(owner));
    const rect = toViewportRect(viewport, toRect(element.getBoundingClientRect()));
    const box = `${rect.left}|${rect.top}|${rect.width}|${rect.height}`;
    if (node.dataset.box !== box) moved = true;
    node.dataset.box = box;
    node.style.left = `${rect.left}px`;
    node.style.top = `${rect.top}px`;
    node.style.width = `${rect.width}px`;
    node.style.height = `${rect.height}px`;
  }
  return moved;
}

function isLinkedElement(element: HTMLElement | null): boolean {
  return element !== null && getEditScope(element) === "source-site" && findLinkedPeers(element, null).length > 0;
}

/**
 * Instances in other frames that a component sheet edit reaches: the definition site, narrowed to the active variant,
 * so the application frame shows which of its elements will change.
 */
function findComponentInstancesInOtherFrames(
  element: HTMLElement,
  scope: VariantScope | null,
  selectedFrame: CanvasFrame,
): Array<{ peer: HTMLElement; rect: Rect }> {
  if (!element.ownerDocument.querySelector("[data-nudge-ui-component-sheet]")) return [];
  const src = element.getAttribute("data-src");
  if (!src) return [];
  const value = JSON.stringify(src);
  const selector = `:is([data-src=${value}], [data-nudge-def=${value}])${scope ? variantScopeSelector(scope) : ""}`;
  const found: Array<{ peer: HTMLElement; rect: Rect }> = [];
  for (const frame of getRegisteredFrames().values()) {
    const doc = frame.contentDocument;
    if (frame === selectedFrame || !doc || doc.querySelector("[data-nudge-ui-component-sheet]")) continue;
    const viewport = measureFrameViewport(frame);
    let peers: HTMLElement[];
    try {
      peers = [...doc.querySelectorAll<HTMLElement>(selector)].slice(0, LINKED_PEER_LIMIT);
    } catch {
      continue;
    }
    for (const peer of peers) {
      const rect = clipRect(toViewportRect(viewport, toRect(peer.getBoundingClientRect())), viewport);
      if (rect) found.push({ peer, rect });
    }
  }
  return found;
}

/** Other elements rendered from the selected element's source site. */
function findLinkedPeers(element: HTMLElement, scope: VariantScope | null): HTMLElement[] {
  const site = sourceSiteSelector(element.getAttribute("data-cid") ?? "", element.getAttribute("data-src") ?? "");
  if (!site) return [];
  // In a component sheet the edit reaches only the active variant's cells.
  const selector = scope && element.closest("[data-nudge-ui-sheet-cell]") ? `${site}${variantScopeSelector(scope)}` : site;
  try {
    return [...element.ownerDocument.querySelectorAll<HTMLElement>(selector)]
      .filter((candidate) => candidate !== element)
      .slice(0, LINKED_PEER_LIMIT);
  } catch {
    return [];
  }
}

export function CanvasElementOverlay(): ReactElement | null {
  const [hover, setHover] = useState<FrameOverlayState | null>(null);
  const [measureState, setMeasureState] = useState<FrameMeasureState | null>(null);
  const [, refreshSelectedGeometry] = useReducer((revision: number) => revision + 1, 0);
  const selected = useSelectedElement();
  // The overlay draws flat chrome over the board, so it follows the selection's own frame rather than the whole board.
  const selectedFrame = findCanvasFrameByDocument(selected?.domElement.ownerDocument);
  const selectedFrameExploded = useFrameExploded(findCanvasCardIdByDocument(selected?.domElement.ownerDocument));
  const selectedElements = useSelectedElements();
  const inlineTextSession = useInlineTextSession();
  const camera = useBoardCamera();
  const presentation = useCanvasPresentation();
  const presentationTransitioning = useCanvasPresentationTransitioning();
  const layoutTransitioning = useCanvasLayoutTransitioning();
  const temporaryAppInteraction = useTemporaryAppInteraction();
  useEffect(() => {
    if (!layoutTransitioning) return;
    setHover(null);
    setMeasureState(null);
  }, [layoutTransitioning]);
  const cards = useCanvasCards(); // Projected geometry must follow card drag and resize updates.
  const cardGeometryKey = cards.map((card) => `${card.id}:${card.x}:${card.y}:${card.width}:${card.height}`).join("|");
  const projectionGeometryKey = `${presentation}:${camera.x}:${camera.y}:${camera.zoom}:${cardGeometryKey}`;
  const previousProjectionGeometryKey = useRef(projectionGeometryKey);
  const dragRef = useRef<CanvasDragState | null>(null);
  /** The dragged element leaves the layout while it moves, so its selection chrome waits for the drop. */
  const [elementDragging, setElementDragging] = useState(false);
  const spacingDragRef = useRef<CanvasSpacingDragState | null>(null);
  const resizeDragRef = useRef<CanvasResizeDragState | null>(null);
  /** The element whose handles the renderers hit-test, re-sent when a renderer (re)connects. */
  const resizeTargetRef = useRef<ResizeTarget | null>(null);
  const pendingSpacingCommitsRef = useRef<PendingSpacingCommit[]>([]);
  const [spacingDragBadge, setSpacingDragBadge] = useState<CanvasSpacingBadgeState | null>(null);
  /** Counts 8px snap steps in the current drag; it keys the handle so each step replays its settle. */
  const [spacingSnapTick, setSpacingSnapTick] = useState(0);
  const measureAltKeyRef = useRef(false);
  const dropGuide = useDropGuide("canvas");
  const projectedDropGuide = projectGuideToCanvas(dropGuide);

  const selectedInCanvas = selectedFrame !== null;
  const selectedRects = selectedInCanvas && !elementDragging
    ? selectedElements.map((candidate) => {
      const frame = findCanvasFrameByDocument(candidate.domElement.ownerDocument);
      return frame === selectedFrame ? toRect(candidate.domElement.getBoundingClientRect()) : null;
    })
    : [];
  const selectedPrimaryIndex = selectedElements.findIndex((candidate) => candidate.domElement === selected?.domElement);
  const selectedLocalRect = selectedRects[selectedPrimaryIndex >= 0 ? selectedPrimaryIndex : 0] ?? null;
  const selectedFrameViewport = selectedInCanvas ? measureFrameViewport(selectedFrame) : null;
  const selectedRect = selectedFrameViewport && selectedLocalRect
    ? toViewportRect(selectedFrameViewport, selectedLocalRect)
    : null;
  const projectedSelectedGeometry = selectedFrameViewport
    ? selectedRects.flatMap((rect, index) => {
      const element = selectedElements[index];
      return rect && element
        ? [{ element, rect: toViewportRect(selectedFrameViewport, rect) }]
        : [];
    })
    : [];

  const componentProps = useComponentProps(selectedElements.length === 1 ? selected : null);
  const activeVariantScope = useActiveVariantScope();
  const linkedPeers = selectedInCanvas && selectedElements.length === 1 && selected && getEditScope(selected.domElement) === "source-site"
    ? findLinkedPeers(selected.domElement, activeVariantScope)
    : [];
  const projectedLinkedPeers = selectedFrameViewport
    ? linkedPeers.flatMap((peer) => {
      // Peers scrolled out of the frame would otherwise be outlined on the board beside it.
      const rect = clipRect(toViewportRect(selectedFrameViewport, toRect(peer.getBoundingClientRect())), selectedFrameViewport);
      return rect ? [{ peer, rect }] : [];
    })
    : [];
  const remoteComponentPeers = selectedFrame && selectedElements.length === 1 && selected && getEditScope(selected.domElement) === "source-site"
    ? findComponentInstancesInOtherFrames(selected.domElement, activeVariantScope, selectedFrame)
    : [];
  projectedLinkedPeers.push(...remoteComponentPeers);
  const selectionIsLinked = componentProps !== null || linkedPeers.length > 0;

  // Camera transforms commit before iframe viewport geometry is readable; re-render once so overlays use the new frame rect.
  useLayoutEffect(() => {
    const geometryChanged = previousProjectionGeometryKey.current !== projectionGeometryKey;
    previousProjectionGeometryKey.current = projectionGeometryKey;
    if (selectedInCanvas && geometryChanged) refreshSelectedGeometry();
  }, [projectionGeometryKey, selectedInCanvas]);
  const selectedBorders = selectedInCanvas && selected
    ? readBorderWidths(selected.domElement)
    : null;

  const outlineNodes = useRef(new Map<HTMLElement, HTMLElement>());
  const outlineRef = (element: HTMLElement) => (node: HTMLElement | null): void => {
    if (node) outlineNodes.current.set(element, node);
    else outlineNodes.current.delete(element);
  };

  // React renders a frame or more after a pan or scroll, so outlines follow the live geometry on their own frame loop.
  useEffect(() => {
    if (!selectedFrame) return;
    const frameDocument = selectedFrame.contentDocument;
    let raf: number | null = null;
    let idleFrames = 0;
    const tick = (): void => {
      raf = null;
      idleFrames = syncOutlinePositions(selectedFrame, outlineNodes.current) ? 0 : idleFrames + 1;
      if (idleFrames < OUTLINE_IDLE_FRAMES) raf = window.requestAnimationFrame(tick);
    };
    const follow = (): void => {
      idleFrames = 0;
      if (raf === null) raf = window.requestAnimationFrame(tick);
    };
    const options = { capture: true, passive: true } as const;
    window.addEventListener("wheel", follow, options);
    frameDocument?.addEventListener("scroll", follow, options);
    return () => {
      window.removeEventListener("wheel", follow, options);
      frameDocument?.removeEventListener("scroll", follow, options);
      if (raf !== null) window.cancelAnimationFrame(raf);
    };
  }, [selectedFrame]);

  useEffect(() => {
    if (!selectedInCanvas || !selected) return;
    const stops = [...selectedElements.map((candidate) => candidate.domElement), ...linkedPeers]
      .map((element) => observeSelectedGeometry(element, refreshSelectedGeometry));
    return () => stops.forEach((stop) => stop());
  }, [selected, selectedElements, selectedInCanvas, linkedPeers.length]);

  useEffect(() => {
    const broadcastMeasureModifier = (altKey: boolean): void => {
      measureAltKeyRef.current = altKey;
      for (const [cardId, iframe] of getRegisteredFrames()) {
        connectFrame(cardId, iframe).post({ type: "measure-modifier", altKey });
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Alt" || measureAltKeyRef.current) return;
      broadcastMeasureModifier(true);
    };
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.key === "Alt") broadcastMeasureModifier(false);
    };
    const onBlur = (): void => broadcastMeasureModifier(false);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  // Computed once per selection change, never per hover, so the measurement exclusion needs no per-hover scan.
  const selectedIdentity = useMemo((): ElementIdentity | null => {
    const el = selected?.domElement;
    if (!el) return null;
    const elementId = el.getAttribute(RENDERER_ELEMENT_ID_ATTR);
    return elementId ? { elementId } : null;
  }, [selected?.domElement]);

  const resizeTargetElement = selectedInCanvas && selectedElements.length === 1 && selected && !elementDragging
    && isResizable(selected.domElement)
    ? selected.domElement
    : null;
  const resizeTargetId = resizeTargetElement ? selectedIdentity?.elementId ?? null : null;
  // The handles keep their screen size at any card zoom, so the renderer hit-tests them in its own, scaled px.
  const resizeHandleSize = selectedFrameViewport && selectedFrameViewport.scale > 0
    ? Math.round((RESIZE_HANDLE_SIZE / selectedFrameViewport.scale) * 1000) / 1000
    : RESIZE_HANDLE_SIZE;
  useEffect(() => {
    const previous = resizeTargetRef.current;
    const next: ResizeTarget | null = resizeTargetElement && resizeTargetId && selectedFrame
      ? {
        iframe: selectedFrame,
        element: {
          elementId: resizeTargetId,
          cid: resizeTargetElement.getAttribute("data-cid") ?? "",
          src: resizeTargetElement.getAttribute("data-src") ?? "",
        },
        handleSize: resizeHandleSize,
      }
      : null;
    resizeTargetRef.current = next;
    // A resize whose element is no longer the selection (picked elsewhere mid-drag) ends here, so a late release
    // commits nothing.
    if (resizeDragRef.current && resizeDragRef.current.element !== resizeTargetElement) clearResizeDrag(resizeDragRef);
    if (previous && previous.iframe !== next?.iframe) postResizeTarget(previous.iframe, null);
    if (next) postResizeTarget(next.iframe, next);
  }, [resizeTargetId, resizeTargetElement, selectedFrame, resizeHandleSize]);

  // Undo/redo/revert/clear remove the record synchronously; restore the authored declaration before the next replace-styles lands.
  useEffect(() => {
    return subscribeActiveDraftChanges(() => {
      reconcilePendingSpacingCommits(pendingSpacingCommitsRef.current);
    });
  }, []);

  useEffect(() => {
    const refreshSpacingPreviewOverlay = (drag: CanvasSpacingDragState): void => {
      const descriptor: SpacingDescriptor = {
        kind: drag.affordance.kind,
        property: drag.affordance.property,
        side: drag.affordance.side,
      };
      const affordance = getSpacingAffordanceForDescriptor(drag.element, descriptor);
      const rect = toRect(drag.element.getBoundingClientRect());
      const borders = readBorderWidths(drag.element);
      const elementId = drag.element.getAttribute(RENDERER_ELEMENT_ID_ATTR);
      setHover((current) => {
        if (!current
          || current.iframe !== drag.iframe
          || current.identity.elementId !== elementId
          || !current.spacing
          || current.spacing.kind !== descriptor.kind
          || current.spacing.property !== descriptor.property
          || current.spacing.side !== descriptor.side) {
          return current;
        }
        return {
          ...current,
          rect,
          borders,
          spacingGuides: affordance?.affectedGuides ?? [],
          spacingAreas: affordance?.affectedAreas ?? [],
          spacingHandleBadge: current.spacingHandleBadge && affordance
            ? { ...current.spacingHandleBadge, value: affordance.value }
            : current.spacingHandleBadge,
        };
      });
    };

    const moveSpacingDrag = (drag: CanvasSpacingDragState, point: { x: number; y: number }, shiftKey: boolean): void => {
      if (applySpacingPreview(drag, point, shiftKey)) {
        setSpacingSnapTick((tick) => tick + 1);
      }
      setSpacingDragBadge(spacingBadgeForDrag(drag, point, shiftKey));
      refreshSpacingPreviewOverlay(drag);
    };

    const finishSpacingDrag = (
      drag: CanvasSpacingDragState,
      point: { x: number; y: number },
      shiftKey: boolean,
      cancelled: boolean,
    ): void => {
      if (spacingDragRef.current === drag) spacingDragRef.current = null;
      setSpacingDragBadge(null);
      if (cancelled) {
        restoreSpacingPreview(drag);
        refreshSpacingPreviewOverlay(drag);
      } else {
        applySpacingPreview(drag, point, shiftKey);
        const records = commitSpacingDrag(drag);
        if (records.length > 0) {
          pushPendingSpacingCommit(pendingSpacingCommitsRef.current, {
            iframe: drag.iframe,
            element: drag.element,
            property: drag.affordance.property,
            committedValue: spacingValueCss(drag.currentValue),
            keys: records.map((record) => changeKey(record)),
            originalInlineValue: drag.originalInlineValue,
            originalInlinePriority: drag.originalInlinePriority,
          });
        }
        refreshSpacingPreviewOverlay(drag);
      }
      clearDropGuide("canvas");
      if (!cancelled) selectGestureElement(drag.element);
    };

    const unsubscribe = subscribeCanvasRendererMessages(({ frame, message: data }) => {
      if (data.type === "renderer-hello" || data.type === "frame-ready") {
        frame.post({ type: "measure-modifier", altKey: measureAltKeyRef.current });
        const target = resizeTargetRef.current;
        frame.post(resizeTargetMessage(target?.iframe === frame.iframe ? target : null));
      }
      if (data.type === "renderer-hello") return;

      if (data.type === "projection-applied") {
        releasePendingSpacingCommits(pendingSpacingCommitsRef.current, frame.iframe);
        return;
      }

      if (getCanvasLayoutTransitioning()) return;

      if (data.type === "element-hover") {
        const msg = data;
        if (!msg.cid) return;
        if (msg.rect === null) {
          setHover((current) => current?.cardId === frame.cardId ? null : current);
          return;
        }
        const spacingDescriptor = msg.hoverSpacing ?? msg.spacing ?? null;
        const hoverPoint = msg.point ?? null;
        const hoverElement = spacingDescriptor ? frame.element(msg) : null;
        const frameDocument = frame.document();
        const hoverAffordance = spacingDescriptor && hoverElement
          ? getSpacingAffordanceForDescriptor(hoverElement, spacingDescriptor)
          : spacingDescriptor && hoverPoint && frameDocument
            ? getSpacingHoverAtPoint(frameDocument, hoverPoint.x, hoverPoint.y)
            : null;
        const matchingAffordance = spacingDescriptorMatches(hoverAffordance, spacingDescriptor)
          ? hoverAffordance
          : null;
        const spacingGuides = matchingAffordance?.affectedGuides ?? [];
        const spacingAreas = matchingAffordance?.affectedAreas ?? [];
        const handleAffordance = msg.spacing && hoverElement
          ? getSpacingAffordanceForDescriptor(hoverElement, msg.spacing)
          : null;
        const spacingHandleBadge = hoverPoint
          && handleAffordance
          && spacingDescriptorMatches(handleAffordance, msg.spacing)
          ? { point: hoverPoint, value: handleAffordance.value }
          : null;
        // Hover messages arrive every frame; the peer query runs once per element entered, not per message.
        const hoverRect = msg.rect;
        setHover((current) => ({
          iframe: frame.iframe,
          identity: { elementId: msg.elementId },
          rect: hoverRect,
          borders: msg.borders ?? { top: 0, right: 0, bottom: 0, left: 0 },
          cardId: frame.cardId,
          spacing: spacingGuides.length > 0 ? spacingDescriptor : null,
          spacingGuides,
          spacingAreas,
          spacingHandleBadge,
          linked: current?.iframe === frame.iframe && current.identity.elementId === msg.elementId
            ? current.linked
            : isLinkedElement(hoverElement ?? frame.element(msg)),
        }));
      } else if (data.type === "element-measure-state") {
        const msg = data;
        setMeasureState({
          iframe: frame.iframe,
          altKey: msg.altKey,
          pointerOverPage: msg.pointerOverPage,
        });
      } else if (data.type === "element-click") {
        if (!isElementClickMessage(data, frame.identity)) return;
        const msg = data;
        if (!msg.cid) return;
        handleElementClick(msg, frame);
      } else if (data.type === "inline-text-intent") {
        if (!isInlineTextIntentMessage(data, frame.identity)) return;
        if (getSelectedElements().length > 1) return;
        const emptyProjection = data.emptyProjectionId
          ? Array.from(frame.document()?.querySelectorAll<Element>(`[${EMPTY_TEXT_PROJECTION_ATTR}]`) ?? [])
            .find((candidate) => candidate.getAttribute(EMPTY_TEXT_PROJECTION_ATTR) === data.emptyProjectionId)
          : null;
        const element = emptyProjection ?? frame.element(data);
        if (!element) return;
        handleInlineTextEditIntent(data.intent === "double-click"
          ? { kind: "double-click", target: element, point: data.point }
          : {
            kind: "pointer-down",
            target: element,
            point: data.point,
            clickCount: data.clickCount ?? 0,
          });
      } else if (data.type === "element-deselect") {
        clearResizeDrag(resizeDragRef);
        clearSpacingDrag(spacingDragRef);
        setSpacingDragBadge(null);
        endElementDrag(dragRef);
        setElementDragging(false);
        clearDropGuide("canvas");
        setSelectedElement(null);
      } else if (data.type === "element-drag-start") {
        if (getSelectedElements().length > 1) {
          showToast({ tone: "error", title: "Select a single element to drag it" });
          return;
        }
        const msg = data;
        const element = frame.element(msg);
        if (!element) return;
        clearResizeDrag(resizeDragRef);
        clearSpacingDrag(spacingDragRef);
        endElementDrag(dragRef);
        setElementDragging(false);
        const startPoint = msg.startPoint ?? msg.point;
        if (msg.resize !== undefined && msg.resize !== null) {
          // A stale handle (the selection moved on in the layer tree) starts nothing rather than a move.
          if (typeof msg.resize !== "string" || !isResizeHandle(msg.resize)
            || singleSelectedRendererElement(element) !== element || !isResizable(element)) return;
          const drag = startResizeDrag(frame.iframe, element, planResize(element, msg.resize), startPoint);
          resizeDragRef.current = drag;
          setHover(null);
          applyResizePreview(drag, resizeValuesForDrag(drag.plan, drag.start, msg.point, msg.shiftKey === true));
          return;
        }
        const frameDocument = frame.document();
        const spacing = msg.spacing
          ? getSpacingAffordanceForDescriptor(element, msg.spacing)
          : frameDocument
            ? getSpacingAffordanceAtPoint(frameDocument, startPoint.x, startPoint.y)
            : null;
        const isSpacingDrag = spacing
          && spacing.element === element
          && (!msg.spacing || spacingDescriptorMatches(spacing, msg.spacing));
        if (isSpacingDrag) {
          spacingDragRef.current = {
            iframe: frame.iframe,
            element,
            affordance: spacing,
            start: startPoint,
            startValue: spacing.value,
            currentValue: spacing.value,
            originalInlineValue: element.style.getPropertyValue(spacing.property),
            originalInlinePriority: element.style.getPropertyPriority(spacing.property),
          };
          const drag = spacingDragRef.current;
          selectGestureElement(element);
          setSpacingSnapTick(0);
          moveSpacingDrag(drag, msg.point, msg.shiftKey === true);
          return;
        }
        selectGestureElement(element);
        dragRef.current = { iframe: frame.iframe, element, preview: startDragPreview(element, startPoint) };
        setElementDragging(true);
        // The hovered box was the element's own, and the page reflows under it as soon as the element lifts.
        setHover(null);
        updateDropGuide(msg.point);
      } else if (data.type === "element-drag-move") {
        const resize = resizeDragRef.current;
        if (resize && resize.iframe === frame.iframe) {
          applyResizePreview(resize, resizeValuesForDrag(resize.plan, resize.start, data.point, data.shiftKey === true));
          return;
        }
        const spacing = spacingDragRef.current;
        if (spacing && spacing.iframe === frame.iframe) {
          moveSpacingDrag(spacing, data.point, data.shiftKey === true);
          return;
        }
        updateDropGuide(data.point);
      } else if (data.type === "element-drag-end") {
        const msg = data;
        const resize = resizeDragRef.current;
        if (resize && resize.iframe === frame.iframe) {
          resizeDragRef.current = null;
          if (msg.cancelled) {
            restoreResizePreview(resize);
          } else {
            applyResizePreview(resize, resizeValuesForDrag(resize.plan, resize.start, msg.point, msg.shiftKey === true));
            commitResizeDrag(resize, pendingSpacingCommitsRef.current);
          }
          return;
        }
        const spacing = spacingDragRef.current;
        if (spacing && spacing.iframe === frame.iframe) {
          finishSpacingDrag(spacing, msg.point, msg.shiftKey === true, msg.cancelled === true);
          return;
        }
        const current = dragRef.current;
        const frameDocument = frame.document();
        if (!msg.cancelled && current && current.iframe === frame.iframe && frameDocument) {
          // The release commits the drop the preview last showed, measured with the page reflowed around it.
          const { drop, rejection } = current.preview.finish();
          if (drop && !moveElement(current.element, drop)) {
            showToast({ tone: "error", title: "Couldn't move this element", description: "Try dropping it again." });
          } else if (rejection) {
            showToast({ tone: "error", title: rejection.message });
            const outline = outlineNodes.current.get(current.element);
            if (outline) shake(outline);
          }
          selectGestureElement(current.element);
        }
        endElementDrag(dragRef);
        setElementDragging(false);
        clearDropGuide("canvas");
      } else if (data.type === "element-delete") {
        const element = singleSelectedRendererElement(frame.element(data));
        const selectedElement = element ? resolveSelectionFromElement(element) : null;
        if (selectedElement && deleteElement(selectedElement)) setSelectedElement(null);
      } else if (data.type === "element-nudge") {
        const element = singleSelectedRendererElement(frame.element(data));
        const record = element ? nudgeElement(element, data.key) : null;
        if (element && record) {
          selectGestureElement(element);
        }
      } else if (data.type === "wrap-request") {
        // The chord acts on the selection only when it lives in the frame that asked.
        const frameDocument = frame.document();
        const current = getSelectedElements();
        if (current.length > 0 && current.every((selected) => selected.domElement.ownerDocument === frameDocument)) {
          wrapSelectedElements();
        }
      } else if (data.type === "history-request") {
        const msg = data;
        if (msg.action === "redo") {
          redo();
        } else {
          undo();
        }
      } else if (data.type === "inspector-toggle-request") {
        toggleInspector();
      } else if (data.type === "inspector-open-request") {
        setInspectorOpen(true);
      }

      function updateDropGuide(point: { x: number; y: number }): void {
        const current = dragRef.current;
        const frameDocument = frame.document();
        if (!current || current.iframe !== frame.iframe || !frameDocument) return;
        const { drop } = current.preview.update(point);
        if (!drop) {
          clearDropGuide("canvas");
          return;
        }
        showDropGuide("canvas", frameDocument, drop, current.preview.slotRect());
      }
    });
    return () => {
      unsubscribe();
      clearResizeDrag(resizeDragRef);
      clearSpacingDrag(spacingDragRef);
      endElementDrag(dragRef);
      pendingSpacingCommitsRef.current = [];
      clearDropGuide("canvas");
    };
  }, []);

  if (inlineTextSession && inlineTextSession.host.ownerDocument === selected?.domElement.ownerDocument) return null;
  if (!hover && projectedSelectedGeometry.length === 0 && !projectedDropGuide) return null;

  const hoverViewport = hover ? measureFrameViewport(hover.iframe) : null;
  const projectedHoverRect = hover && hoverViewport ? toViewportRect(hoverViewport, hover.rect) : null;
  const projectedSpacingGuides = hover && hoverViewport ? hover.spacingGuides.map((guide) => toViewportRect(hoverViewport, guide)) : [];
  const projectedSpacingAreas = hover && hoverViewport ? hover.spacingAreas.map((area) => toViewportRect(hoverViewport, area)) : [];
  const spacingBadge = spacingDragBadge
    ?? (hover?.spacingHandleBadge ? { iframe: hover.iframe, ...hover.spacingHandleBadge, snapping: false } : null);
  const projectedSpacingBadge = spacingBadge
    ? toViewportPoint(measureFrameViewport(spacingBadge.iframe), spacingBadge.point)
    : null;
  const hoverSpacing = hover?.spacing ?? null;
  const spacingSnapKey = spacingDragBadge?.snapping ? spacingSnapTick : 0;
  const measureStateForSelectedFrame = measureState?.iframe === selectedFrame ? measureState : null;
  const hoverInSelectedFrame = hover?.iframe === selectedFrame ? hover : null;
  const showGuideOverlay = Boolean(
    selectedElements.length === 1
    && selectedRect
    && selectedFrameViewport
    && measureStateForSelectedFrame?.altKey
    && measureStateForSelectedFrame.pointerOverPage,
  );
  const isSelfHover = Boolean(
    hoverInSelectedFrame
    && selectedIdentity
    && hoverInSelectedFrame.identity.elementId === selectedIdentity.elementId,
  );
  // Selected elements already have a live outline; the hover outline is cached and can lag during spacing previews.
  const showHoverOutline = Boolean(projectedHoverRect && !isSelfHover);
  const showMeasurement = Boolean(
    showGuideOverlay
    && selectedLocalRect
    && hoverInSelectedFrame
    && !isSelfHover,
  );
  // Segment distances stay in frame CSS pixels so labels read the same at any board zoom.
  const measurementSegments = showMeasurement && selectedFrameViewport && selectedLocalRect && hoverInSelectedFrame
    ? getMeasurementGeometry(selectedLocalRect, hoverInSelectedFrame.rect, {
      selectedBorders: selectedBorders ?? undefined,
      hoveredBorders: hoverInSelectedFrame.borders,
    }).segments.map((segment) => ({
      ...segment,
      from: toViewportPoint(selectedFrameViewport, segment.from),
      to: toViewportPoint(selectedFrameViewport, segment.to),
    }))
    : [];

  if (presentationTransitioning || layoutTransitioning || temporaryAppInteraction || selectedFrameExploded) return <InspectorStyle testId="canvas-element-overlay-styles" css={overlayStyles} />;

  return (
    <>
      <InspectorStyle testId="canvas-element-overlay-styles" css={overlayStyles} />
      {showGuideOverlay && selectedRect && selectedFrameViewport ? (
        <MeasurementGuideOverlay
          testId="canvas-measurement-overlay"
          selectedRect={selectedRect}
          guideViewport={selectedFrameViewport}
          segments={measurementSegments}
        />
      ) : null}
      {projectedHoverRect ? (
        <>
          {hoverSpacing ? projectedSpacingAreas.map((area, index) => (
            <div
              key={`${hoverSpacing.property}-area-${index}`}
              className="canvas-spacing-fill"
              data-test="canvas-spacing-fill"
              data-kind={hoverSpacing.kind}
              data-property={hoverSpacing.property}
              data-side={hoverSpacing.side ?? undefined}
              data-area-index={index}
              style={overlayStyle(area)}
              aria-hidden="true"
            />
          )) : null}
          {showHoverOutline ? (
            <div className="canvas-element-overlay" data-linked={hover?.linked ? "true" : undefined} data-test="canvas-hover-outline" style={overlayStyle(projectedHoverRect)} aria-hidden="true" />
          ) : null}
          {hoverSpacing ? projectedSpacingGuides.map((guide, index) => (
            <div
              key={`${hoverSpacing.property}-${index}-${spacingSnapKey}`}
              className="canvas-spacing-guide"
              data-snap={spacingSnapKey > 0 ? "" : undefined}
              data-test="canvas-spacing-guide"
              data-kind={hoverSpacing.kind}
              data-property={hoverSpacing.property}
              data-side={hoverSpacing.side ?? undefined}
              data-guide-index={index}
              style={spacingGuideStyle(guide)}
              aria-hidden="true"
            />
          )) : null}
        </>
      ) : null}
      {projectedLinkedPeers.map(({ peer, rect }, index) => (
        <div
          key={`${peer.getAttribute("data-cid")}-${index}`}
          ref={outlineRef(peer)}
          className="canvas-linked-outline"
          data-test="canvas-linked-outline"
          style={overlayStyle(rect)}
          aria-hidden="true"
        />
      ))}
      {projectedSelectedGeometry.map(({ element, rect }, index) => (
        <div
          key={`${element.cid}-${index}`}
          ref={outlineRef(element.domElement)}
          className="canvas-selected-outline"
          data-linked={selectionIsLinked ? "true" : undefined}
          data-test="canvas-selected-outline"
          data-selected-cid={element.cid}
          data-selected-index={index}
          data-selected-src={element.src}
          style={overlayStyle(rect)}
          aria-hidden="true"
        >
          {resizeTargetElement === element.domElement ? visibleResizeHandles(rect, RESIZE_HANDLE_SIZE).map((handle) => (
            <span
              key={handle}
              className="selection-resize-handle"
              data-handle={handle}
              data-test="selection-resize-handle"
              style={{ width: RESIZE_HANDLE_SIZE, height: RESIZE_HANDLE_SIZE }}
            />
          )) : null}
        </div>
      ))}
      {projectedSpacingBadge && spacingBadge ? (
        <div
          className="canvas-spacing-value-badge"
          data-snapping={spacingBadge.snapping ? "" : undefined}
          data-test="canvas-spacing-value-badge"
          style={{ "--badge-x": `${projectedSpacingBadge.x}px`, "--badge-y": `${projectedSpacingBadge.y}px` } as CSSProperties}
          aria-hidden="true"
        >
          {spacingValueCss(spacingBadge.value)}
        </div>
      ) : null}
      {!measureStateForSelectedFrame?.altKey && selectedElements.length === 1 && selected && selectedRect && selectedLocalRect && selectedFrameViewport ? (
        <SelectionLabel
          element={selected.domElement}
          anchor={selectedRect}
          size={selectedLocalRect}
          bounds={selectedFrameViewport}
          linked={selectionIsLinked}
        />
      ) : null}
      <DropGuideOverlay
        guide={projectedDropGuide}
        lineClassName="canvas-dom-drop-line"
        lineTestId="canvas-dom-drop-line"
        targetClassName="canvas-dom-drop-target"
        targetTestId="canvas-dom-drop-target"
        slotClassName="canvas-dom-drop-slot"
        slotTestId="canvas-dom-drop-slot"
      />
    </>
  );
}

function clipRect(rect: Rect, bounds: Rect): Rect | null {
  const left = Math.max(rect.left, bounds.left);
  const top = Math.max(rect.top, bounds.top);
  const right = Math.min(rect.left + rect.width, bounds.left + bounds.width);
  const bottom = Math.min(rect.top + rect.height, bounds.top + bounds.height);
  return right > left && bottom > top ? { left, top, width: right - left, height: bottom - top } : null;
}
