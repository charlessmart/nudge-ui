import { flowScenarioName } from "../../transport/flows.ts";
import { FlowFrameStatus } from "../flows/FlowFrameStatus.tsx";
import { flowFrameSource, replayCardFlowState, useFlowsState } from "../flows/flowsStore.ts";
import { createVisibleDeadline } from "../flows/visibleDeadline.ts";
import { SketchMarks } from "./sketch/SketchMarks.tsx";
import { componentId, componentSheetUrl, contentDocumentUrl, contentNavigationUrl, contentStartUrl, flowStateOf, flowStateRevision, iterationId } from "./frameContent.ts";
import { refreshHtmlIteration } from "../iterations/coordinator.ts";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement } from "react";
import { CANVAS_RENDERER_ATTR } from "./roleDetection.ts";
import {
  useCanvasCardCount,
  useCanvasCardLabel,
  updateCardUrl,
  resizeCard,
  setCardPosition,
  beginCardGeometryChange,
  selectCard,
  getSelectedCardId,
  useSelectedCardId,
  useFocusedCardId,
  navigateCard,
  getCardEntrance,
  type CanvasCard as CanvasCardData,
} from "./canvasStore.ts";
import { getBoardCamera, type CanvasPresentation } from "./viewStore.ts";
import { IconArrowsDiagonal } from "@tabler/icons-react";
import { connectFrame } from "./frameConnection.ts";
import { registerCardFrame, registerCardFrameSource, unregisterCardFrame, sendProjectionToCard, invalidateCanvasPreviewDocument } from "./projection.ts";
import { Button } from "../ui/Button.tsx";
import { setSelectedElement } from "../selection/selectionStore.ts";
import { clearCanvasStructuralProjectionReports } from "../projection/structuralProjection.ts";
import { clearCanvasRenderedInstanceProjectionReports } from "../projection/renderedInstance.ts";
import { clearCanvasTextProjectionReports } from "../projection/textProjection.ts";
import type { DocumentSession, InspectorSession } from "../session/sessionFactory.ts";
import { disposeBrowserCssInspection } from "../inspection/browserCssInspectionRegistry.ts";
import { releaseDocumentProjection } from "../projection/structuralProjection.ts";
import { disposeRuntimeIdentityClaims } from "../runtime/runtimeIdentityClaims.ts";
import { startClipboardHandoffController } from "../prompt/clipboardHandoff.ts";
import { disposeInlineTextEdit, isInlineTextEditingActive } from "../inline-text/inlineTextEditor.ts";
import { configureNudgeUiRuntime, getNudgeUiRuntimeConfig, type NudgeUiRuntimeConfig } from "../runtime/runtimeConfig.ts";
import { useNudgeUiRuntimeConfig } from "../runtime/useRuntimeConfig.ts";
import { reconcileRuntimeWithDocumentStylesheets } from "../runtime/documentStylesheetOrder.ts";
import { subscribeCanvasRendererMessages } from "./rendererMessageRouter.ts";
import { installFrameScrollbarStyles } from "./frameScrollbarStyles.ts";
import {
  getCanvasResizeEdges,
  resizeCanvasRect,
  resizeFocusWidth,
  type CanvasResizeDirection,
} from "./canvasResize.ts";
import { followSameDocumentNavigation, getDraftContentsForCard } from "../drafts/store.ts";
import { removeFrame } from "../workspace/commands.ts";
import { artifactDocumentUrl } from "../iterations/client.ts";
import { CanvasCardHeader } from "./CanvasCardHeader.tsx";

interface CanvasCardProps {
  card: CanvasCardData;
  presentation?: CanvasPresentation;
  presentationCard?: boolean;
  linkedToActive?: boolean;
  onShowFocus?: (cardId: string) => void;
  onDuplicate?: (cardId: string) => void;
  onCreateIteration?: (cardId: string, position?: { x: number; y: number }) => Promise<string>;
  documentOwner?: InspectorSession;
}

type CardLoadState = "loading" | "ready" | "error";

interface CanvasResizeHandleDefinition {
  readonly direction: CanvasResizeDirection;
  readonly cursor: string;
  readonly transformOrigin: string;
  readonly label: string;
}

const RESIZE_HANDLES: readonly CanvasResizeHandleDefinition[] = [
  { direction: "top-left", cursor: "nwse-resize", transformOrigin: "left top", label: "Resize card from the top-left corner" },
  { direction: "top", cursor: "ns-resize", transformOrigin: "center top", label: "Resize card from the top edge" },
  { direction: "top-right", cursor: "nesw-resize", transformOrigin: "right top", label: "Resize card from the top-right corner" },
  { direction: "right", cursor: "ew-resize", transformOrigin: "right center", label: "Resize card from the right edge" },
  { direction: "bottom-right", cursor: "nwse-resize", transformOrigin: "right bottom", label: "Resize card from the bottom-right corner" },
  { direction: "bottom", cursor: "ns-resize", transformOrigin: "center bottom", label: "Resize card from the bottom edge" },
  { direction: "bottom-left", cursor: "nesw-resize", transformOrigin: "left bottom", label: "Resize card from the bottom-left corner" },
  { direction: "left", cursor: "ew-resize", transformOrigin: "left center", label: "Resize card from the left edge" },
];

/** How long a frame may take, in visible time, to load its document, and then to answer the renderer handshake. */
const FRAME_START_TIMEOUT_MS = 60_000;
const FRAME_HANDSHAKE_TIMEOUT_MS = 15_000;

/** Focus only resizes the width: the frame already fills the board's height. */
const FOCUS_RESIZE_HANDLES = RESIZE_HANDLES.filter((handle) => handle.direction === "left" || handle.direction === "right");

/** The frame's rendered width and the board's, since focus caps a wider frame at the board. */
function focusWidths(handle: HTMLElement): { readonly frame: number; readonly board: number } | null {
  const cardElement = handle.parentElement;
  const board = cardElement?.parentElement;
  return cardElement && board ? { frame: cardElement.offsetWidth, board: board.clientWidth } : null;
}

// Memoised and camera-free: the board sets the zoom-derived scales as CSS variables, so a pan or zoom renders no card.
export const CanvasCard = memo(function CanvasCard({ card, presentation = "canvas", presentationCard = true, linkedToActive = false, onShowFocus, onDuplicate, onCreateIteration, documentOwner }: CanvasCardProps): ReactElement {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const initialUrlRef = useRef(contentNavigationUrl(card.content) ?? contentStartUrl(card.content));
  const flowState = flowStateOf(card.content);
  const flowRevision = flowStateRevision(flowState);
  const flowRevisionRef = useRef(flowRevision);
  // An edited recipe starts a new frame at the state's own route, wherever the old frame had got to.
  if (flowRevisionRef.current !== flowRevision) {
    flowRevisionRef.current = flowRevision;
    initialUrlRef.current = contentStartUrl(card.content);
  }
  const flows = useFlowsState();
  // A flow frame shows its stored snapshot unless it is the one live frame (ADR-0057).
  const flowSource = flowState ? flowFrameSource(flows, card.id, flowState) : null;
  const flowMode = flowSource?.mode ?? null;
  // A new document element per recipe and per mode, so a frame never carries a scenario or a renderer across them.
  const frameKey = iterationId(card.content) ?? (flowState ? `${flowRevision ?? ""}:${flowMode ?? ""}` : "live");
  const navigationUrlRef = useRef(contentNavigationUrl(card.content));
  const sheetComponentId = componentId(card.content);
  const sheetComponentIdRef = useRef(sheetComponentId);
  const documentSessionRef = useRef<{ document: Document; session: DocumentSession } | null>(null);
  const frameRuntimeRef = useRef<NudgeUiRuntimeConfig | null>(null);
  const [loadState, setLoadState] = useState<CardLoadState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [creatingIteration, setCreatingIteration] = useState(false);
  const [iterationError, setIterationError] = useState<string | null>(null);
  const runtimeConfig = useNudgeUiRuntimeConfig();
  const canRemove = useCanvasCardCount() > 1;
  const routeLabel = useCanvasCardLabel(card);
  const frameLabel = runtimeConfig.demo === true && runtimeConfig.demoCardLabels?.length && card.title
    ? card.title
    : routeLabel;
  const selectedCardId = useSelectedCardId();
  const focusedCardId = useFocusedCardId();
  const isSelected = selectedCardId === card.id;
  const isFocused = focusedCardId === card.id;
  const isFocusPresentationCard = presentation === "focus" && presentationCard;
  // Read once at mount: a frame of a flow that is just opening slides in, staggered by its column.
  const [entranceColumn] = useState(() => getCardEntrance(card.id));

  const disposeDocumentSession = useCallback((): void => {
    documentSessionRef.current?.session.dispose();
    documentSessionRef.current = null;
  }, []);

  const loadFrame = useCallback((url?: string): void => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    if (getSelectedCardId() === card.id) setSelectedElement(null);
    disposeDocumentSession();
    invalidateCanvasPreviewDocument(card.id);
    setLoadState("loading");
    setErrorMessage(null);
    iframe.setAttribute("src", url ?? iframe.src);
  }, [card.id, disposeDocumentSession]);

  const bindDocumentSession = useCallback((): void => {
    const frameDocument = iframeRef.current?.contentDocument;
    if (!documentOwner || !frameDocument) return;
    // The initial about:blank document is discarded by navigation; a blocked frame's Window may be inaccessible.
    if (frameDocument.URL === "about:blank") return;
    if (documentSessionRef.current?.document === frameDocument) return;
    disposeDocumentSession();
    const session = documentOwner.createDocumentSession(frameDocument);
    session.registerCleanup(() => disposeBrowserCssInspection(frameDocument));
    session.registerCleanup(() => releaseDocumentProjection(frameDocument));
    session.registerCleanup(() => disposeRuntimeIdentityClaims(frameDocument));
    session.registerCleanup(() => disposeInlineTextEdit("frame-disposed", frameDocument));
    session.registerCleanup(startClipboardHandoffController(frameDocument));
    session.registerCleanup(installFrameScrollbarStyles(frameDocument));
    documentSessionRef.current = { document: frameDocument, session };
  }, [disposeDocumentSession, documentOwner]);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    registerCardFrameSource(card.id, iframe);
    bindDocumentSession();
    return () => {
      disposeDocumentSession();
      unregisterCardFrame(card.id);
    };
  }, [bindDocumentSession, card.id, frameKey, disposeDocumentSession]);

  useEffect(() => {
    if (card.content.kind !== "iteration" || loadState !== "ready") return;
    const artifactId = card.content.artifactId;
    let active = true;
    let checking = false;
    let reloadPending = false;
    const timer = window.setInterval(() => {
      const workspace = getDraftContentsForCard(card.id);
      // Pending inspector edits still project over preview.html; do not replace that base until they are saved.
      if (checking || isInlineTextEditingActive() || workspace?.changes.length || workspace?.structuralChanges.length) return;
      checking = true;
      const frame = iframeRef.current;
      if (!frame) { checking = false; return; }
      void refreshHtmlIteration(card.id, artifactId, frame).then((changed) => {
        reloadPending ||= changed;
        const latest = getDraftContentsForCard(card.id);
        if (active && reloadPending && !isInlineTextEditingActive() && !latest?.changes.length && !latest?.structuralChanges.length) {
          reloadPending = false;
          loadFrame(`${artifactDocumentUrl(artifactId)}?revision=${Date.now()}`);
        }
      }).catch(() => undefined).finally(() => { checking = false; });
    }, 1500);
    return () => { active = false; window.clearInterval(timer); };
  }, [iterationId(card.content), card.id, loadFrame, loadState]);

  function handleReload(): void {
    loadFrame();
  }

  function handleRemove(): void {
    if (getSelectedCardId() === card.id) setSelectedElement(null);
    removeFrame(card.id);
  }

  async function handleIteration(position?: { x: number; y: number }): Promise<string | undefined> {
    if (creatingIteration || !onCreateIteration || loadState !== "ready") return;
    setCreatingIteration(true);
    setIterationError(null);
    try { return await onCreateIteration(card.id, position); }
    catch (error) { setIterationError(error instanceof Error ? error.message : "The unlinked frame could not be created."); }
    finally { setCreatingIteration(false); }
  }

  /** The controller half of the handshake: announce workspace identity. */
  function sendParentReady(): void {
    if (iframeRef.current) connectFrame(card.id, iframeRef.current).post({ type: "parent-ready" });
  }

  function adoptFrameRuntime(runtime: NudgeUiRuntimeConfig): void {
    frameRuntimeRef.current = runtime;
    if (getSelectedCardId() !== card.id) return;
    const frameDocument = iframeRef.current?.contentDocument;
    if (!frameDocument) return;
    try {
      configureNudgeUiRuntime(runtime);
      const configured = getNudgeUiRuntimeConfig();
      const reconciled = reconcileRuntimeWithDocumentStylesheets(configured, frameDocument);
      if (reconciled !== configured) configureNudgeUiRuntime(reconciled);
    } catch {
      // Ignore malformed same-origin renderer metadata and keep the last valid runtime.
    }
  }

  useEffect(() => {
    if (!isSelected || !frameRuntimeRef.current) return;
    adoptFrameRuntime(frameRuntimeRef.current);
  }, [isSelected]);

  const flowFrameRendered = useRef(false);
  useLayoutEffect(() => {
    if (!flowFrameRendered.current) {
      flowFrameRendered.current = true;
      return;
    }
    if (getSelectedCardId() === card.id) setSelectedElement(null);
    disposeDocumentSession();
    invalidateCanvasPreviewDocument(card.id);
    setLoadState("loading");
    setErrorMessage(null);
  }, [frameKey]);

  useEffect(() => {
    return subscribeCanvasRendererMessages(({ frame, message: data }) => {
      if (frame.cardId !== card.id) return;
      // A renderer that booted after the iframe load event asks for the identity announcement it missed.
      if (data.type === "renderer-hello") {
        sendParentReady();
        return;
      }

      if (data.type === "frame-ready") {
        adoptFrameRuntime(data.runtime);
        setLoadState("ready");
        setErrorMessage(null);
        if (data.url && !iterationId(card.content)) updateCardUrl(card.id, data.url);
        if (iframeRef.current) {
          registerCardFrame(card.id, iframeRef.current);
          sendProjectionToCard(card, iframeRef.current);
          void replayCardFlowState(card.id, iframeRef.current);
        }
        return;
      }


      if (data.type === "frame-runtime") {
        adoptFrameRuntime(data.runtime);
        return;
      }

      if (data.type === "frame-metadata") {
        if (data.url && !iterationId(card.content)) followSameDocumentNavigation(card.id, data.url);
        return;
      }

      if (data.type === "frame-error") {
        setLoadState("error");
        setErrorMessage(data.message || "Frame failed to load");
      }
    });
  }, [card.id, iterationId(card.content)]);

  useLayoutEffect(() => {
    if (!contentNavigationUrl(card.content)) {
      // Spent by the frame reporting its URL; forget it so the next navigation there still loads.
      navigationUrlRef.current = undefined;
      return;
    }
    if (navigationUrlRef.current === contentNavigationUrl(card.content)) return;
    navigationUrlRef.current = contentNavigationUrl(card.content);
    loadFrame(contentNavigationUrl(card.content));
  }, [contentNavigationUrl(card.content), loadFrame]);

  useLayoutEffect(() => {
    // A sheet routed to another component in Focus view loads that component's page in place.
    if (sheetComponentId === undefined || sheetComponentIdRef.current === sheetComponentId) return;
    sheetComponentIdRef.current = sheetComponentId;
    loadFrame(componentSheetUrl(sheetComponentId));
  }, [sheetComponentId, loadFrame]);

  // Timed in visible time from when the frame exists, and again from its load event: a hidden tab or a frame waiting its
  // turn behind others has not failed to load.
  useEffect(() => {
    const iframe = iframeRef.current;
    if (loadState !== "loading" || !iframe) return;
    let loaded = false;
    let deadline = createVisibleDeadline(document, FRAME_START_TIMEOUT_MS);
    const onLoad = (): void => {
      if (loaded) return;
      loaded = true;
      deadline = createVisibleDeadline(document, FRAME_HANDSHAKE_TIMEOUT_MS);
    };
    iframe.addEventListener("load", onLoad);
    const timer = window.setInterval(() => {
      if (!deadline.expired()) return;
      window.clearInterval(timer);
      setLoadState("error");
      setErrorMessage(loaded ? "Frame load timed out" : `The page did not load within ${FRAME_START_TIMEOUT_MS / 1000} s`);
    }, 500);
    return () => {
      window.clearInterval(timer);
      iframe.removeEventListener("load", onLoad);
    };
  }, [loadState, frameKey]);
  // A late handshake still recovers: the message listener stays installed in the error state.

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    function onLoad(): void {
      if (getSelectedCardId() === card.id) setSelectedElement(null);
      disposeDocumentSession();
      // A reload creates a new renderer document; drop the old frame's diagnostics while it handshakes.
      invalidateCanvasPreviewDocument(card.id);
      clearCanvasStructuralProjectionReports(card.id);
      clearCanvasRenderedInstanceProjectionReports(card.id);
      clearCanvasTextProjectionReports(card.id);
      bindDocumentSession();
      sendParentReady();
    }
    iframe.addEventListener("load", onLoad);
    return () => iframe.removeEventListener("load", onLoad);
  }, [bindDocumentSession, card.id, frameKey, disposeDocumentSession]);

  const [isDragging, setIsDragging] = useState(false);
  const dragRef = useRef({ startX: 0, startY: 0, cardX: 0, cardY: 0 });
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => { resizeCleanupRef.current?.(); dragCleanupRef.current?.(); };
  }, []);

  const handleToolbarPointerDown = useCallback((e: React.PointerEvent) => {
    // SAFETY: pointer events on the card target are HTMLElements in this DOM context.
    const target = e.target as HTMLElement;
    if (target.closest("button, input, a, select, textarea, [contenteditable='true']")) return;

    if (getSelectedCardId() !== card.id) setSelectedElement(null);
    selectCard(card.id);

    e.stopPropagation();
    e.preventDefault();
    const iterationDrag = e.altKey && !!onCreateIteration && card.content.kind !== "component" && loadState === "ready" && !creatingIteration;
    // Iteration creation history already records where the new frame was dropped.
    const commitMove = iterationDrag ? null : beginCardGeometryChange(card.id);
    let moved = false;
    let iterationId: string | undefined;
    let creationStarted = false;
    let cancelled = false;
    let position = { x: card.x, y: card.y };
    const zoom = getBoardCamera().zoom;

    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      cardX: card.x,
      cardY: card.y,
    };
    setIsDragging(true);

    // SAFETY: pointerdown targets are HTMLElements in the card DOM.
    (e.target as HTMLElement).setPointerCapture(e.pointerId);

    function onMove(ev: PointerEvent): void {
      const dx = (ev.clientX - dragRef.current.startX) / zoom;
      const dy = (ev.clientY - dragRef.current.startY) / zoom;
      moved ||= Math.hypot(ev.clientX - dragRef.current.startX, ev.clientY - dragRef.current.startY) >= 6;
      position = { x: dragRef.current.cardX + dx, y: dragRef.current.cardY + dy };
      if (iterationDrag) {
        if (iterationId) setCardPosition(iterationId, position.x, position.y);
        else if (moved && !creationStarted) {
          creationStarted = true;
          void handleIteration(position).then((id) => {
            if (!id) return;
            iterationId = id;
            if (cancelled) {
              removeFrame(id, { undoable: false });
              selectCard(card.id);
            } else setCardPosition(id, position.x, position.y);
          });
        }
      } else setCardPosition(card.id, position.x, position.y);
    }

    function cleanup(): void {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      dragCleanupRef.current = null;
    }
    function onCancel(): void {
      cleanup();
      setIsDragging(false);
      cancelled = true;
      commitMove?.();
      if (iterationId) {
        removeFrame(iterationId, { undoable: false });
        selectCard(card.id);
      }
    }
    function onUp(): void {
      cleanup();
      setIsDragging(false);
      commitMove?.();
      if (iterationId) setCardPosition(iterationId, position.x, position.y);
    }
    dragCleanupRef.current?.();
    dragCleanupRef.current = onCancel;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  }, [card.id, card.x, card.y, onCreateIteration, loadState, creatingIteration]);

  const handleCardPointerDown = useCallback(() => {
    if (getSelectedCardId() !== card.id) setSelectedElement(null);
    selectCard(card.id);
  }, [card.id]);

  const navigate = useCallback((href: string) => {
    setSelectedElement(null);
    navigateCard(card.id, href);
  }, [card.id]);

  const handleResizeStart = useCallback((e: React.PointerEvent<HTMLDivElement>, direction: CanvasResizeDirection) => {
    e.stopPropagation();
    e.preventDefault();

    resizeCleanupRef.current?.();

    const target = e.currentTarget;
    const pointerId = e.pointerId;
    const startX = e.clientX;
    const startY = e.clientY;
    const focusStart = isFocusPresentationCard ? focusWidths(target) : null;
    const start = {
      x: card.x,
      y: card.y,
      width: card.width,
      height: card.height,
    };
    const zoom = getBoardCamera().zoom;
    const commitResize = beginCardGeometryChange(card.id);

    function onMove(ev: PointerEvent): void {
      if (ev.pointerId !== pointerId) return;
      if (focusStart) {
        const edge = direction === "left" ? "left" : "right";
        resizeCard(card.id, resizeFocusWidth(focusStart.frame, edge, ev.clientX - startX, focusStart.board), card.height);
        return;
      }
      const delta = {
        x: (ev.clientX - startX) / zoom,
        y: (ev.clientY - startY) / zoom,
      };
      const next = resizeCanvasRect(start, direction, delta);
      resizeCard(card.id, next.width, next.height, { x: next.x, y: next.y });
    }

    function cleanup(): void {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      target.removeEventListener("lostpointercapture", onLostPointerCapture);
      if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId);
      if (resizeCleanupRef.current === cleanup) resizeCleanupRef.current = null;
      commitResize();
    }

    function onUp(ev: PointerEvent): void {
      if (ev.pointerId !== pointerId) return;
      cleanup();
    }

    function onCancel(ev: PointerEvent): void {
      if (ev.pointerId !== pointerId) return;
      cleanup();
    }

    function onLostPointerCapture(ev: PointerEvent): void {
      if (ev.pointerId !== pointerId) return;
      cleanup();
    }

    resizeCleanupRef.current = cleanup;
    // SAFETY: the resize handle is an HTMLDivElement in this DOM context.
    target.setPointerCapture?.(pointerId);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    target.addEventListener("lostpointercapture", onLostPointerCapture);
  }, [card, isFocusPresentationCard]);

  function handleResizeKeyDown(event: React.KeyboardEvent<HTMLDivElement>, direction: CanvasResizeDirection): void {
    const isArrowKey = event.key === "ArrowRight"
      || event.key === "ArrowLeft"
      || event.key === "ArrowDown"
      || event.key === "ArrowUp";
    if (!isArrowKey) return;

    event.preventDefault();
    event.stopPropagation();

    const step = event.shiftKey ? 40 : 20;
    const delta = {
      x: event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0,
      y: event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0,
    };
    const edges = getCanvasResizeEdges(direction);
    if ((delta.x !== 0 && edges.horizontal === null) || (delta.y !== 0 && edges.vertical === null)) return;
    const focusStart = isFocusPresentationCard ? focusWidths(event.currentTarget) : null;
    const commitResize = beginCardGeometryChange(card.id);
    if (focusStart && edges.horizontal) {
      resizeCard(card.id, resizeFocusWidth(focusStart.frame, edges.horizontal, delta.x, focusStart.board), card.height);
    } else {
      const next = resizeCanvasRect(card, direction, delta);
      resizeCard(card.id, next.width, next.height, { x: next.x, y: next.y });
    }
    commitResize();
  }

  return (
    <div
      className={`canvas-card${linkedToActive ? " is-linked" : ""}${isDragging ? " is-dragging" : ""}${isSelected ? " is-selected" : ""}${isFocused ? " is-focused" : ""}${isFocusPresentationCard ? " is-focus-presentation" : ""}${presentationCard ? " is-presentation-card" : ""}${entranceColumn === undefined ? "" : " is-entering"}`}
      data-card-id={card.id}
      tabIndex={presentation === "canvas" ? 0 : undefined}
      role="group"
      aria-label={`Frame: ${frameLabel}`}
      style={{
        position: "absolute",
        visibility: presentation === "focus" && !presentationCard ? "hidden" : undefined,
        pointerEvents: presentation === "focus" && !presentationCard ? "none" : undefined,
        // Focus keeps the frame's own width, centred and capped at the board, so leaving focus is a plain zoom out.
        left: isFocusPresentationCard ? 0 : card.x,
        right: isFocusPresentationCard ? 0 : undefined,
        top: isFocusPresentationCard ? 0 : card.y,
        width: card.width,
        maxWidth: isFocusPresentationCard ? "100%" : undefined,
        marginInline: isFocusPresentationCard ? "auto" : undefined,
        height: isFocusPresentationCard ? "100%" : card.height,
        ...(entranceColumn === undefined ? {} : { "--canvas-card-entrance-column": entranceColumn }),
      } as CSSProperties}
      onPointerDown={presentation === "canvas" ? handleCardPointerDown : undefined}
    >
      {presentation === "canvas" ? (
        <CanvasCardHeader
          card={card}
          label={frameLabel}
          canRemove={canRemove}
          iterationBusy={creatingIteration}
          iterationDisabled={loadState !== "ready"}
          iterationError={iterationError}
          onShowFocus={onShowFocus ? () => onShowFocus(card.id) : undefined}
          onDuplicate={onDuplicate && card.content.kind === "route" ? () => onDuplicate(card.id) : undefined}
          onCreateIteration={onCreateIteration && card.content.kind !== "component" ? () => void handleIteration() : undefined}
          onRemove={handleRemove}
          onNavigate={navigate}
          onPointerDown={handleToolbarPointerDown}
        />
      ) : null}
      <div className="canvas-card__frame">
        {/* A snapshot is static HTML that paints at once; only its inspector is still starting. */}
        {loadState === "loading" && flowMode !== "pending" && flowMode !== "snapshot" ? (
          <div className="canvas-card__loading" data-test={`canvas-card-loading-${card.id}`}>
            Loading preview...
          </div>
        ) : loadState === "error" ? (
          <div className="canvas-card__error" data-test={`canvas-card-error-${card.id}`}>
            <p>{errorMessage || "Frame could not be loaded"}</p>
            <div className="canvas-card__error-actions">
              <Button size="compact" variant="secondary" onClick={handleReload}>Retry</Button>
              <Button size="compact" variant="danger" onClick={handleRemove}>Remove</Button>
            </div>
          </div>
        ) : null}
        {flowMode === "pending" ? null : <iframe
          key={frameKey}
          {...(flowState && flowMode === "live" ? { name: flowScenarioName(flowState.scenario) } : {})}
          {...(flowMode === "snapshot" ? { "data-flow-snapshot": "" } : {})}
          ref={iframeRef}
          className="canvas-card__iframe"
          src={card.content.kind === "iteration"
            ? contentDocumentUrl(card.content)
            : flowSource?.mode === "snapshot" ? flowSource.src : initialUrlRef.current}
          title={frameLabel}
          {...{ [CANVAS_RENDERER_ATTR]: "" }}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
          data-test={`canvas-card-iframe-${card.id}`}
        />}
        {flowState && flowSource ? <FlowFrameStatus cardId={card.id} binding={flowState} source={flowSource} /> : null}
        <SketchMarks cardId={card.id} host={loadState === "ready" ? iframeRef.current : null} placement="card" />
      </div>
      {(presentation === "canvas" ? RESIZE_HANDLES : isFocusPresentationCard ? FOCUS_RESIZE_HANDLES : []).map((handle) => (
        <div
          key={handle.direction}
          className={`canvas-card__resize-handle canvas-card__resize-handle--${handle.direction}`}
          data-test={`canvas-card-resize-${card.id}${handle.direction === "bottom-right" ? "" : `-${handle.direction}`}`}
          data-resize-direction={handle.direction}
          style={{
            transformOrigin: handle.transformOrigin,
            cursor: handle.cursor,
          }}
          onPointerDown={(event) => handleResizeStart(event, handle.direction)}
          onKeyDown={(event) => handleResizeKeyDown(event, handle.direction)}
          role="button"
          aria-label={handle.direction === "bottom-right" ? "Resize card" : handle.label}
          tabIndex={0}
        >
          {handle.direction === "bottom-right" ? <IconArrowsDiagonal size={12} aria-hidden="true" /> : null}
        </div>
      ))}
    </div>
  );
});
