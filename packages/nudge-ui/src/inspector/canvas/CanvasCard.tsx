import { flowScenarioName } from "../../transport/flows.ts";
import { FlowFrameStatus } from "../flows/FlowFrameStatus.tsx";
import { flowFrameSource, replayCardFlowState, useFlowsState } from "../flows/flowsStore.ts";
import { createVisibleDeadline } from "../flows/visibleDeadline.ts";
import { SketchMarks } from "./sketch/SketchMarks.tsx";
import { componentSheetUrl, contentDocumentUrl, contentNavigationUrl, contentStartUrl, flowStateOf, flowStateRevision, iterationId } from "./frameContent.ts";
import { refreshHtmlIteration } from "../iterations/coordinator.ts";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement } from "react";
import { CANVAS_RENDERER_ATTR } from "./roleDetection.ts";
import {
  useCanRemoveCanvasCard,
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
  getCanvasCards,
  getPageCards,
  batchCanvasChanges,
  type CanvasCard as CanvasCardData,
} from "./canvasStore.ts";
import { getBoardCamera, setBoardCamera, type CanvasPresentation } from "./viewStore.ts";
import { createEdgePan, SNAP_DISTANCE, snapToFrames } from "./cardDrag.ts";
import { cardPage } from "./canvasPages.ts";
import { cardScreenDistance } from "./layout.ts";
import { IconArrowsDiagonal } from "@tabler/icons-react";
import { ensureFrameClient } from "./frameClientScript.ts";
import { dropPagePicture, useFrameActivity, watchPageUse } from "./frameActivity.ts";
import { connectFrame } from "./frameConnection.ts";
import { verifyFrameEdits } from "./frameVerification.ts";
import { getCanvasProjectionStatus, registerCardFrame, registerCardFrameSource, unregisterCardFrame, sendProjectionToCard, invalidateCanvasPreviewDocument } from "./projection.ts";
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
import { getDraftContentsForCard } from "../drafts/store.ts";
import { deleteDesign, removeFrame } from "../workspace/commands.ts";
import { showToast } from "../ui/Toast.tsx";
import { artifactDocumentUrl } from "../iterations/client.ts";
import { CanvasCardHeader } from "./CanvasCardHeader.tsx";
import { PagePicture } from "./PagePicture.tsx";
import { fileOf } from "./places.ts";

export interface CanvasCardProps {
  card: CanvasCardData;
  /** False for the canvas while a component is open, and the other way around. */
  onOpenPage?: boolean;
  presentation?: CanvasPresentation;
  presentationCard?: boolean;
  linkedToActive?: boolean;
  onShowFocus?: (cardId: string) => void;
  /** Returns the copy. A copy that is being dragged starts at its position. */
  onDuplicate?: (cardId: string, dragged?: { x: number; y: number }) => string | undefined;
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

const FRAME_START_TIMEOUT_MS = 60_000;
const FRAME_HANDSHAKE_TIMEOUT_MS = 15_000;

const FOCUS_RESIZE_HANDLES = RESIZE_HANDLES.filter((handle) => handle.direction === "left" || handle.direction === "right");

function artifactOf(cardId: string): string | undefined {
  return iterationId(getCanvasCards().find((card) => card.id === cardId)?.content);
}

function focusWidths(handle: HTMLElement): { readonly frame: number; readonly board: number } | null {
  const cardElement = handle.parentElement;
  const board = cardElement?.parentElement;
  return cardElement && board ? { frame: cardElement.offsetWidth, board: board.clientWidth } : null;
}

// Memoised and camera-free: the board sets the zoom-derived scales as CSS variables, so a pan or zoom renders no card.
export const CanvasCard = memo(function CanvasCard({ card, onOpenPage = true, presentation = "canvas", presentationCard = true, linkedToActive = false, onShowFocus, onDuplicate, onCreateIteration, documentOwner }: CanvasCardProps): ReactElement {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const activity = useFrameActivity(card.id);
  const flowState = flowStateOf(card.content);
  const flows = useFlowsState();
  const flowSource = flowState ? flowFrameSource(flows, card.id, flowState) : null;
  const flowMode = flowSource?.mode ?? null;
  const hasFrame = (activity === "running" || activity === "paused") && flowMode !== "pending";
  // A new document element per recipe and per mode, so a frame never carries a scenario or a renderer across them.
  const frameKey = !hasFrame ? "none"
    : iterationId(card.content) ?? (flowState ? `${flowStateRevision(flowState) ?? ""}:${flowMode ?? ""}` : "live");
  // Where the frame started. It has moved on by itself since, and another `src` would load the page again.
  const startRef = useRef({ frameKey: "", url: "" });
  if (startRef.current.frameKey !== frameKey) startRef.current = { frameKey, url: contentStartUrl(card.content) };
  const navigationUrlRef = useRef(contentNavigationUrl(card.content));
  const sheetUrl = card.content.kind === "component" ? componentSheetUrl(card.content) : null;
  const documentSessionRef = useRef<{ document: Document; session: DocumentSession } | null>(null);
  const frameRuntimeRef = useRef<NudgeUiRuntimeConfig | null>(null);
  const [loadState, setLoadState] = useState<CardLoadState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [creatingIteration, setCreatingIteration] = useState(false);
  const [iterationError, setIterationError] = useState<string | null>(null);
  const runtimeConfig = useNudgeUiRuntimeConfig();
  const canRemove = useCanRemoveCanvasCard(card.id);
  const onDisk = fileOf(card.content) !== null;
  const routeLabel = useCanvasCardLabel(card);
  const frameLabel = runtimeConfig.demo === true && runtimeConfig.demoCardLabels?.length && card.title
    ? card.title
    : routeLabel;
  const selectedCardId = useSelectedCardId();
  const focusedCardId = useFocusedCardId();
  const isSelected = selectedCardId === card.id;
  const isFocused = focusedCardId === card.id;
  const isFocusPresentationCard = presentation === "focus" && presentationCard;
  const hidden = !onOpenPage || (presentation === "focus" && !presentationCard);
  const [entranceColumn] = useState(() => getCardEntrance(card.id));

  const disposeDocumentSession = useCallback((): void => {
    documentSessionRef.current?.session.dispose();
    documentSessionRef.current = null;
  }, []);

  const loadFrame = useCallback((url?: string): void => {
    dropPagePicture(card.id);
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
    session.registerCleanup(watchPageUse(frameDocument));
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

  const wasPausedRef = useRef(false);
  useEffect(() => {
    const resumed = wasPausedRef.current && activity === "running";
    wasPausedRef.current = activity === "paused";
    const page = resumed ? iframeRef.current?.contentDocument : null;
    const applied = page ? getCanvasProjectionStatus(page)?.appliedRevision : undefined;
    // Edits made while the page stood still were applied to it, but not checked.
    if (page && applied !== undefined) verifyFrameEdits(card.id, page, applied);
  }, [activity, card.id]);

  useEffect(() => {
    if (card.content.kind !== "iteration" || loadState !== "ready") return;
    const artifactId = card.content.artifactId;
    let active = true;
    let checking = false;
    let reloadPending = false;
    const timer = window.setInterval(() => {
      const workspace = getDraftContentsForCard(card.id);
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

  async function handleDelete(): Promise<void> {
    const artifactId = iterationId(card.content);
    if (!artifactId) return;
    if (getSelectedCardId() === card.id) setSelectedElement(null);
    try { await deleteDesign(artifactId); }
    catch (error) { showToast({ tone: "error", title: "Could not delete the file", description: error instanceof Error ? error.message : undefined }); }
  }

  async function handleIteration(position?: { x: number; y: number }): Promise<string | undefined> {
    if (creatingIteration || !onCreateIteration || loadState !== "ready") return;
    setCreatingIteration(true);
    setIterationError(null);
    try { return await onCreateIteration(card.id, position); }
    catch (error) { setIterationError(error instanceof Error ? error.message : "The unlinked frame could not be created."); }
    finally { setCreatingIteration(false); }
  }

  function sendParentReady(): void {
    if (iframeRef.current) connectFrame(card.id, iframeRef.current).post({ type: "parent-ready" });
  }

  function adoptFrameRuntime(runtime: NudgeUiRuntimeConfig): void {
    frameRuntimeRef.current = runtime;
    if (getSelectedCardId() !== card.id) return;
    const frameDocument = iframeRef.current?.contentDocument;
    if (!frameDocument) return;
    try {
      // What is in the library belongs to the project, and a design says that it has no components.
      const { componentContracts, componentCatalog } = getNudgeUiRuntimeConfig();
      configureNudgeUiRuntime(componentContracts.length > 0 ? { ...runtime, componentContracts, ...(componentCatalog ? { componentCatalog } : {}) } : runtime);
      const configured = getNudgeUiRuntimeConfig();
      const reconciled = reconcileRuntimeWithDocumentStylesheets(configured, frameDocument);
      if (reconciled !== configured) configureNudgeUiRuntime(reconciled);
    } catch {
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
        if (data.url && !iterationId(card.content)) updateCardUrl(card.id, data.url);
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
      navigationUrlRef.current = undefined;
      return;
    }
    if (navigationUrlRef.current === contentNavigationUrl(card.content)) return;
    navigationUrlRef.current = contentNavigationUrl(card.content);
    loadFrame(contentNavigationUrl(card.content));
  }, [contentNavigationUrl(card.content), loadFrame]);

  useEffect(() => {
    const page = loadState === "ready" ? iframeRef.current?.contentWindow : null;
    if (!sheetUrl || !page) return;
    // Only the hash differs, which the sheet follows without loading again.
    if (page.location.href !== sheetUrl) page.location.replace(sheetUrl);
  }, [loadState, sheetUrl]);

  // Timed in visible time from frame creation and again from load, so hidden or queued frames are not treated as failures.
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

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    function onLoad(): void {
      if (getSelectedCardId() === card.id) setSelectedElement(null);
      disposeDocumentSession();
      invalidateCanvasPreviewDocument(card.id);
      clearCanvasStructuralProjectionReports(card.id);
      clearCanvasRenderedInstanceProjectionReports(card.id);
      clearCanvasTextProjectionReports(card.id);
      bindDocumentSession();
      ensureFrameClient(iframeRef.current?.contentDocument);
      sendParentReady();
    }
    iframe.addEventListener("load", onLoad);
    return () => iframe.removeEventListener("load", onLoad);
  }, [bindDocumentSession, card.id, frameKey, disposeDocumentSession]);

  const [isDragging, setIsDragging] = useState(false);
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
    // A copy is of the same kind: a live frame stays live, and only Unlink makes a design of it.
    const unlinked = iterationId(card.content) !== undefined;
    const copies = (e.altKey || e.metaKey)
      && (unlinked ? !!onCreateIteration && loadState === "ready" && !creatingIteration : !!onDuplicate && card.content.kind === "route");
    const commitMove = copies ? null : beginCardGeometryChange(card.id);
    let moved = false;
    let copyId: string | undefined;
    let creationStarted = false;
    let cancelled = false;
    let position = { x: card.x, y: card.y };
    const start = { x: e.clientX, y: e.clientY };
    let pointer = start;
    // The point of the canvas under the pointer, so that the frame stays under it while the canvas moves.
    const canvasPoint = (): { x: number; y: number } => {
      const camera = getBoardCamera();
      return { x: (pointer.x - camera.x) / camera.zoom, y: (pointer.y - camera.y) / camera.zoom };
    };
    const held = canvasPoint();
    const grip = { x: held.x - card.x, y: held.y - card.y };
    const board = target.closest<HTMLElement>('[data-test="canvas-board"]');
    const boardRect = board?.getBoundingClientRect();
    const edgePan = boardRect ? createEdgePan(start, boardRect) : null;
    let panFrame: number | null = null;
    let pannedAt = 0;
    setIsDragging(true);

    // SAFETY: pointerdown targets are HTMLElements in the card DOM.
    (e.target as HTMLElement).setPointerCapture(e.pointerId);

    function headerHeight(id: string): number {
      const header = board?.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(id)}"] > .canvas-card__header`);
      return header ? -header.offsetTop : 0;
    }

    function snapped(from: { x: number; y: number }): { x: number; y: number } {
      if (!board) return from;
      const camera = getBoardCamera();
      const viewport = { width: board.clientWidth, height: board.clientHeight };
      const others = getPageCards(cardPage(card))
        .filter((other) => other.id !== (copies ? copyId : card.id) && cardScreenDistance(other, camera, viewport) === 0)
        .map((other) => ({ ...other, header: headerHeight(other.id) }));
      return snapToFrames({ ...from, width: card.width, height: card.height, header: headerHeight(copyId ?? card.id) }, others, SNAP_DISTANCE / camera.zoom);
    }

    function pan(now: number): void {
      panFrame = null;
      const speed = edgePan?.(pointer);
      if (!speed || (speed.x === 0 && speed.y === 0)) return;
      const elapsed = Math.min(now - pannedAt, 50);
      pannedAt = now;
      const camera = getBoardCamera();
      batchCanvasChanges(() => {
        setBoardCamera({ ...camera, x: camera.x + speed.x * elapsed, y: camera.y + speed.y * elapsed });
        place();
      });
      panFrame = requestAnimationFrame(pan);
    }

    function onMove(ev: PointerEvent): void {
      pointer = { x: ev.clientX, y: ev.clientY };
      moved ||= Math.hypot(pointer.x - start.x, pointer.y - start.y) >= 6;
      place();
      if (moved && panFrame === null) {
        pannedAt = performance.now();
        panFrame = requestAnimationFrame(pan);
      }
    }

    function place(): void {
      const point = canvasPoint();
      position = { x: point.x - grip.x, y: point.y - grip.y };
      if (moved) position = snapped(position);
      if (copies) {
        if (copyId) setCardPosition(copyId, position.x, position.y);
        else if (moved && !creationStarted) {
          creationStarted = true;
          if (!unlinked) copyId = onDuplicate?.(card.id, position);
          else void handleIteration(position).then((id) => {
            if (!id) return;
            copyId = id;
            if (cancelled) {
              discardCopy(id);
            } else setCardPosition(id, position.x, position.y);
          });
        }
      } else setCardPosition(card.id, position.x, position.y);
    }

    function discardCopy(id: string): void {
      const artifactId = artifactOf(id);
      if (artifactId) void deleteDesign(artifactId).catch(() => undefined);
      else removeFrame(id, { undoable: false });
      selectCard(card.id);
    }
    function cleanup(): void {
      if (panFrame !== null) cancelAnimationFrame(panFrame);
      panFrame = null;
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
      if (copyId) discardCopy(copyId);
    }
    function onUp(): void {
      cleanup();
      setIsDragging(false);
      commitMove?.();
      if (copyId) setCardPosition(copyId, position.x, position.y);
    }
    dragCleanupRef.current?.();
    dragCleanupRef.current = onCancel;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  }, [card, onCreateIteration, onDuplicate, loadState, creatingIteration]);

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

  // What holds on to the page of this frame mounts with it. React keeps the last render of a component, and with it the page.
  const readyFrame = loadState === "ready" ? iframeRef.current : null;

  return (
    <div
      className={`canvas-card${linkedToActive ? " is-linked" : ""}${isDragging ? " is-dragging" : ""}${isSelected ? " is-selected" : ""}${isFocused ? " is-focused" : ""}${isFocusPresentationCard ? " is-focus-presentation" : ""}${presentationCard ? " is-presentation-card" : ""}${entranceColumn === undefined ? "" : " is-entering"}`}
      data-card-id={card.id}
      tabIndex={presentation === "canvas" && onOpenPage ? 0 : undefined}
      role="group"
      aria-label={`Frame: ${frameLabel}`}
      style={{
        position: "absolute",
        visibility: hidden ? "hidden" : undefined,
        pointerEvents: hidden ? "none" : undefined,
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
      {presentation === "canvas" && onOpenPage ? (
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
          onDelete={iterationId(card.content) ? () => void handleDelete() : undefined}
          onNavigate={navigate}
          onPointerDown={handleToolbarPointerDown}
        />
      ) : null}
      <div className={`canvas-card__frame${activity === "paused" ? " is-paused" : ""}`}>
        {loadState === "loading" && flowMode !== "pending" && flowMode !== "snapshot" ? (
          <div className="canvas-card__loading" data-test={`canvas-card-loading-${card.id}`}>
            Loading preview...
          </div>
        ) : loadState === "error" ? (
          <div className="canvas-card__error" data-test={`canvas-card-error-${card.id}`}>
            <p>{errorMessage || "Frame could not be loaded"}</p>
            <div className="canvas-card__error-actions">
              <Button size="compact" variant="secondary" onClick={handleReload}>Retry</Button>
              {canRemove ? <Button size="compact" variant="secondary" onClick={handleRemove}>{onDisk ? "Hide" : "Remove from canvas"}</Button> : null}
            </div>
          </div>
        ) : null}
        {!hasFrame ? null : <iframe
          key={frameKey}
          {...(flowState && flowMode === "live" ? { name: flowScenarioName(flowState.scenario) } : {})}
          {...(flowMode === "snapshot" ? { "data-flow-snapshot": "" } : {})}
          ref={iframeRef}
          className="canvas-card__iframe"
          src={card.content.kind === "iteration"
            ? contentDocumentUrl(card.content)
            : flowSource?.mode === "snapshot" ? flowSource.src : startRef.current.url}
          title={frameLabel}
          {...{ [CANVAS_RENDERER_ATTR]: "" }}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
          data-test={`canvas-card-iframe-${card.id}`}
        />}
        {loadState === "error" ? null : <PagePicture cardId={card.id} frame={readyFrame} />}
        {flowState && flowSource ? <FlowFrameStatus cardId={card.id} binding={flowState} source={flowSource} /> : null}
        {readyFrame ? <SketchMarks cardId={card.id} host={readyFrame} placement="card" /> : null}
      </div>
      {(!onOpenPage ? [] : presentation === "canvas" ? RESIZE_HANDLES : isFocusPresentationCard ? FOCUS_RESIZE_HANDLES : []).map((handle) => (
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
