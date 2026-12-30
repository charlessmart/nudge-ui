import { FlowBoardOverlay } from "../flows/FlowBoardOverlay.tsx";
import { getCanonicalFrameProjection } from "./projection.ts";
import { iterationId, contentSourceUrl, getLinkedFrameIds } from "./frameContent.ts";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactElement } from "react";
import { IconExternalLink } from "@tabler/icons-react";
import {
  useCanvasCards,
  useActivePage,
  getActivePage,
  getPageCards,
  canRemoveCanvasCard,
  activateIframeWorkspace,
  getSelectedCardId,
  getFocusedCardId,
  getCanvasCards,
  batchCanvasChanges,
  fitAllCards,
  focusCanvasCards,
  focusCard,
  useSelectedCardId,
  useFocusedCardId,
  resizeCard,
  setCardPosition,
  updateCardTitle,
  addCanvasCard,
  selectCard,
  deselectCard,
  CARD_GAP,
  type CanvasCard as CanvasCardData,
  updateCardUrl,
  setBoardViewportProvider,
} from "./canvasStore.ts";
import {
  MIN_CAMERA_ZOOM,
  setBoardCamera,
  getBoardCamera,
  getCanvasPresentation,
  setCanvasPresentation,
  hasFitAllRan,
  useBoardCamera,
  useCanvasPresentation,
  useCanvasPresentationTransitioning,
  useCanvasLayoutTransitioning,
  useTemporaryAppInteraction,
  setTemporaryAppInteraction,
  setAppToolActive,
  type CanvasCamera,
} from "./viewStore.ts";
import { CanvasCard, type CanvasCardProps } from "./CanvasCard.tsx";
import { PageCard } from "./PageCard.tsx";
import { isPageSurface } from "./pageSurface.ts";
import { canvasFrameHost } from "./canvasFrame.ts";
import { useCanvasLayoutAnimation } from "./useCanvasLayoutAnimation.ts";
import { getCanvasChromeScaleVariables } from "./resizeHandleScale.ts";
import { followFocusBoardWidth } from "./canvasResize.ts";
import { getActiveDraftChanges, getChangesList, subscribeActiveDraftChanges } from "../drafts/store.ts";
import { subscribeOriginalPreview } from "../shell/originalPreview.ts";
import { recordCanvasStructuralProjectionReports } from "../projection/structuralProjection.ts";
import { recordCanvasRenderedInstanceProjectionReports } from "../projection/renderedInstance.ts";
import { recordCanvasTextProjectionReports } from "../projection/textProjection.ts";
import {
  projectToAllReadyCards,
  recordCanvasProjectionApplied,
  getFrameRegistryVersion,
  subscribeFrameRegistry,
} from "./projection.ts";
import { connectFrame, toViewportPoint, toViewportRect, type FrameConnection, type FrameViewport } from "./frameConnection.ts";
import { LINK_POPOVER_HEIGHT, LINK_POPOVER_WIDTH, placeLinkPopover, type LinkPopoverAnchor } from "./linkPopoverPlacement.ts";
import { normalizeUrl, normalizedUrlKey } from "./normalizeUrl.ts";
import { mirrorEditorAddress } from "./editorAddress.ts";
import { disposeInlineTextEdit } from "../inline-text/inlineTextEditor.ts";
import {
  isDebugViewPhaseMessage,
  isProjectionAppliedMessage,
  isKeyboardShortcutMessage,
  isRenderedInstanceProjectionReportMessage,
  isTextProjectionReportMessage,
  isStructuralProjectionReportMessage,
} from "./frameProtocol.ts";
import { wheelPanDelta } from "./wheelPan.ts";
import { zoomCameraAbout, zoomCameraAtPointer } from "./canvasGestures.ts";
import canvasWorkspaceStyles from "./CanvasWorkspace.css?inline";
import canvasCardStyles from "./CanvasCard.css?inline";
import foundationStyles from "../ui/Foundation.css?inline";
import { useInspectorOpen } from "../shell/openStore.ts";
import { isEditableEvent } from "../shell/shortcuts.ts";
import { useInspectorSession } from "../session/sessionContext.tsx";
import { isNudgeUiFeatureEnabled } from "../runtime/runtimeConfig.ts";
import { useNudgeUiRuntimeConfig } from "../runtime/useRuntimeConfig.ts";
import { subscribeCanvasRendererMessages } from "./rendererMessageRouter.ts";
import {
  adjacentCanvasZoomLevel,
  CanvasToolbar,
  type CanvasInteractionTool,
} from "./CanvasToolbar.tsx";
import { APP_INTERACTION_KEY, canvasToolForEvent, canvasToolForCode, canvasZoomStepForEvent, claimShortcutKey, inspectionViewForCode } from "./keyboardShortcuts.ts";
import { canvasToolEffects, type BoardPointerState } from "./toolEffects.ts";
import { getExplodeView, getOutlinesView, setAnimationSpeed, setAnimationsPaused, setExplodeView, setOutlinesView, useAnimationSpeed, useAnimationsPaused, useExplodeView, useOutlinesView, useSpacingView } from "./debugViewStore.ts";
import { MAX_ANIMATION_SPEED, PAUSED_ANIMATION_SPEED } from "./animationSpeed.ts";
import { rendererDesiredState, sendRendererState, sendRendererStateToAll } from "./rendererState.ts";
import { clearFramesExploded, setFrameExploded } from "./frameViewState.ts";
import { refreshFrameActivity, useFrameActivity } from "./frameActivity.ts";
import { startPageRest } from "./pageRest.ts";
import { cardPage, COMPONENTS_PAGE, isAppCard, MAIN_PAGE } from "./canvasPages.ts";
import { overlaps } from "./layout.ts";
import { PageTransitionOverlay } from "./PageTransition.tsx";
import { verifyFrameEdits } from "./frameVerification.ts";
import { InspectionBar } from "./InspectionBar.tsx";
import canvasToolbarStyles from "./CanvasToolbar.css?inline";
import sketchToolBarStyles from "./sketch/SketchToolBar.css?inline";
import { getActiveCanvasFrame } from "./activeCanvasDocument.ts";
import { startSketch } from "./sketch/SketchWorkspace.tsx";
import { cancelSketchInteraction, useSketchInteractionActive } from "./sketch/interaction.ts";
import { setSketchMarksMovable } from "./sketch/marksStore.ts";
import { isNudgeUiDev } from "../runtime/devFlag.ts";
import { createCommentCursor, DESIGN_SELECT_CURSOR, PAN_CURSOR } from "../ui/customCursors.ts";
import { addLinkedFrame, createIteration as createWorkspaceIteration, removeFrame } from "../workspace/commands.ts";
import { getSelectedElements, setSelectedElement } from "../selection/selectionStore.ts";

import { setCommentToolActive } from "../comments/store.ts";
import { InspectorStyle } from "../ui/InspectorStyle.tsx";
import { leaveComponent } from "../library/openComponent.ts";
import { ComponentBackButton } from "./ComponentBackButton.tsx";
import { mirrorAppRootIntoSheets } from "./sheetRootMirror.ts";
import { getLivePage } from "../livePage/livePage.ts";
import { getCanvasEditorHost, provideCanvasEditorBoard, type CanvasEditorBoard } from "../livePage/canvasEditor.ts";
import { headingRule } from "../ui/headingStyle.ts";
import { useArtifactArrivals } from "../iterations/arrivals.ts";

const WORKSPACE_STYLES = [
  foundationStyles,
  canvasWorkspaceStyles,
  canvasCardStyles,
  canvasToolbarStyles,
  sketchToolBarStyles,
  headingRule(".flow-board__title", "var(--canvas-toolbar-scale, 1)"),
].join("\n");
const PRESENTATION_TRANSITION_MS = 200;
const FOCUS_EXIT_ZOOM = 0.9;
const CAMERA_STEP_ANIMATION: KeyframeAnimationOptions = { duration: 200, easing: "ease-out" };
const WHEEL_SETTLE_MS = 150;
const PRESENTATION_TRANSITION_EASING = "ease-in-out";
const PANEL_RESERVED_INSET = { left: "var(--panel-reserve-start)", right: "var(--panel-reserve-end)" } as const;

function focusFrameLeavingForCanvas(board: HTMLElement): { card: CanvasCardData; width: number } | null {
  const cards = getCanvasCards();
  const activeId = getSelectedCardId() ?? getFocusedCardId();
  const card = cards.find((candidate) => candidate.id === activeId) ?? cards[0];
  if (!card) return null;
  const width = Math.min(card.width, board.clientWidth);
  if (width < card.width) resizeCard(card.id, width, card.height);
  return { card, width };
}

interface RectSnapshot {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

function snapshotRect(rect: DOMRect): RectSnapshot {
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  };
}

interface LinkPreviewState {
  readonly frame: FrameConnection;
  readonly url: string;
  readonly rect: RectSnapshot;
  readonly point: { readonly x: number; readonly y: number } | null;
}

/** The canvas stays as it is while a component is open, so that going back to it is instant. */
function PagedCard({ onOpenPage, ...props }: CanvasCardProps & { readonly onOpenPage: boolean }): ReactElement | null {
  const activity = useFrameActivity(props.card.id);
  return onOpenPage || activity !== "away" ? <CanvasCard {...props} onOpenPage={onOpenPage} /> : null;
}

export interface CanvasWorkspaceProps {
  readonly primaryUrl: string | null;
}

export function CanvasWorkspace({ primaryUrl }: CanvasWorkspaceProps): ReactElement | null {
  const pageSurface = isPageSurface();
  const livePage = pageSurface ? getLivePage() : null;
  const liveCardIdRef = useRef<string | null>(null);
  const runtimeConfig = useNudgeUiRuntimeConfig();
  const inspectorSession = useInspectorSession();
  const inspectorOpen = useInspectorOpen();
  const cards = useCanvasCards();
  const camera = useBoardCamera();
  const presentation = useCanvasPresentation();
  const presentationTransitioning = useCanvasPresentationTransitioning();
  const selectedCardId = useSelectedCardId();
  const focusedCardId = useFocusedCardId();
  const sketchActive = useSketchInteractionActive();
  const sketchEnabled = isNudgeUiDev()
    && (runtimeConfig.demo !== true || isNudgeUiFeatureEnabled(runtimeConfig.features, "sketch"));
  const canvasIterationsEnabled = isNudgeUiFeatureEnabled(runtimeConfig.features, "canvasIterations");
  useArtifactArrivals((!pageSurface || livePage !== null) && runtimeConfig.demo !== true);
  useSyncExternalStore(subscribeFrameRegistry, getFrameRegistryVersion);
  const sketchAvailable = sketchEnabled && getActiveCanvasFrame() !== null;

  const boardRef = useRef<HTMLDivElement>(null);
  const boardContentRef = useRef<HTMLDivElement>(null);
  const wheelSettleTimerRef = useRef<number | null>(null);
  const cameraStepAnimationRef = useRef<Animation | null>(null);
  useCanvasLayoutAnimation(boardRef, cards, camera, presentation);
  const panningRef = useRef(false);
  const panOriginRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const cameraAtPanStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const framePanContextRef = useRef<FrameViewport | null>(null);
  const spaceHeldRef = useRef(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const updateSpaceHeld = useCallback((held: boolean): void => {
    spaceHeldRef.current = held;
    setSpaceHeld(held);
  }, []);
  const fitAllScheduledRef = useRef(false);
  const activatedPrimaryUrlRef = useRef<string | null>(null);
  const [boardMeasured, setBoardMeasured] = useState(false);
  const demoSeededRef = useRef(false);
  const previousPresentationRef = useRef(presentation);
  const presentationAnimationRef = useRef<Animation | null>(null);

  const [boardCursorClass, setBoardCursorClass] = useState("");
  const [selectedTool, setInteractionTool] = useState<CanvasInteractionTool>(runtimeConfig.demo === true && !inspectorOpen ? "select" : "design");
  const temporaryAppInteraction = useTemporaryAppInteraction();
  const layoutTransitioning = useCanvasLayoutTransitioning();
  const outlinesView = useOutlinesView();
  const explodeView = useExplodeView();
  const spacingView = useSpacingView();
  const animationSpeed = useAnimationSpeed();
  const animationsPaused = useAnimationsPaused();
  const pointerState: BoardPointerState = boardCursorClass === "is-grabbing"
    ? "grabbing"
    : boardCursorClass !== "" ? "grabbable" : "idle";
  const toolEffects = useMemo(
    () => canvasToolEffects({
      tool: selectedTool,
      outlines: outlinesView,
      explode: explodeView,
      spacing: spacingView,
      animationSpeed: animationsPaused ? PAUSED_ANIMATION_SPEED : animationSpeed,
      presentation,
      layoutTransitioning,
      sketchActive,
      temporaryAppInteraction,
      pointer: pointerState,
    }),
    [animationSpeed, animationsPaused, explodeView, layoutTransitioning, outlinesView, pointerState, presentation, selectedTool, sketchActive, spacingView, temporaryAppInteraction],
  );
  const {
    tool: interactionTool,
    appInteractive,
    inspectionBarActive,
    debugView: activeDebugView,
    rendererInteractionsEnabled,
    rendererCursor,
    linksOpenInCards,
    commentToolActive,
  } = toolEffects;
  const marksMovable = interactionTool === "design" && !sketchActive;
  useEffect(() => {
    setSketchMarksMovable(marksMovable);
  }, [marksMovable]);
  useEffect(() => () => setSketchMarksMovable(false), []);
  const boardCursor = toolEffects.boardCursor === "grabbing"
    ? "grabbing"
    : toolEffects.boardCursor === "pan"
      ? PAN_CURSOR
    : toolEffects.boardCursor === "comment"
      ? createCommentCursor(boardRef.current)
    : toolEffects.boardCursor === "design"
      ? DESIGN_SELECT_CURSOR
      : undefined;
  const activeDebugViewRef = useRef(activeDebugView);
  activeDebugViewRef.current = activeDebugView;
  const presentationCardId = selectedCardId ?? focusedCardId ?? cards[0]?.id ?? null;
  const activePage = useActivePage();
  const componentOpen = activePage === COMPONENTS_PAGE;
  const pageCards = useMemo(() => cards.filter((card) => cardPage(card) === activePage), [activePage, cards]);
  const linkedFrameIds = getLinkedFrameIds(pageCards, selectedCardId);

  const [linkPreview, setLinkPreview] = useState<LinkPreviewState | null>(null);
  const linkPreviewTimerRef = useRef<number | null>(null);
  const linkPreviewHoveredRef = useRef(false);
  const linkPopoverRef = useRef<HTMLButtonElement | null>(null);
  const [linkPopoverSize, setLinkPopoverSize] = useState<{ readonly width: number; readonly height: number } | null>(null);

  const dismissLinkPreview = useCallback(() => {
    if (linkPreviewTimerRef.current !== null) {
      window.clearTimeout(linkPreviewTimerRef.current);
      linkPreviewTimerRef.current = null;
    }
    linkPreviewHoveredRef.current = false;
    setLinkPreview(null);
  }, []);

  const scheduleLinkPreviewDismiss = useCallback(() => {
    if (linkPreviewTimerRef.current !== null) window.clearTimeout(linkPreviewTimerRef.current);
    linkPreviewTimerRef.current = window.setTimeout(() => {
      linkPreviewTimerRef.current = null;
      if (!linkPreviewHoveredRef.current) setLinkPreview(null);
    }, 220);
  }, []);

  const keepLinkPreview = useCallback(() => {
    if (linkPreviewTimerRef.current !== null) {
      window.clearTimeout(linkPreviewTimerRef.current);
      linkPreviewTimerRef.current = null;
    }
    linkPreviewHoveredRef.current = true;
  }, []);

  const openLinkInNewFrame = useCallback((url: string) => {
    const normalized = normalizeUrl(url);
    if (!normalized || normalized.origin !== window.location.origin) return;
    const card = getCanvasCards().filter(isAppCard).find((candidate) => {
      const route = normalizeUrl(contentSourceUrl(candidate.content));
      return route && normalizedUrlKey(route) === normalizedUrlKey(normalized);
    }) ?? addCanvasCard(url);
    selectCard(card.id);
    const board = boardRef.current;
    if (board) focusCanvasCards([card.id], { width: board.clientWidth, height: board.clientHeight });
    dismissLinkPreview();
  }, [dismissLinkPreview]);

  useEffect(() => {
    if (!linksOpenInCards) dismissLinkPreview();
  }, [dismissLinkPreview, linksOpenInCards]);

  useEffect(() => {
    if (!linkPreview) return;
    if (!linkPreview.frame.iframe.isConnected || !cards.some((card) => card.id === linkPreview.frame.cardId)) {
      dismissLinkPreview();
    }
  }, [cards, dismissLinkPreview, linkPreview]);

  useEffect(() => () => {
    if (linkPreviewTimerRef.current !== null) window.clearTimeout(linkPreviewTimerRef.current);
  }, []);

  useLayoutEffect(() => {
    const popover = linkPopoverRef.current;
    if (!popover) {
      setLinkPopoverSize(null);
      return;
    }
    const width = popover.offsetWidth;
    const height = popover.offsetHeight;
    setLinkPopoverSize((current) => (current?.width === width && current?.height === height ? current : { width, height }));
  }, [linkPreview?.url]);

  useLayoutEffect(() => {
    const previousPresentation = previousPresentationRef.current;
    previousPresentationRef.current = presentation;
    if (previousPresentation === presentation) return;
    presentationAnimationRef.current?.cancel();
    presentationAnimationRef.current = null;
    if (!presentationTransitioning) return;

    const board = boardRef.current;
    const card = cards.find((candidate) => candidate.id === presentationCardId);
    const cardElement = presentationCardId
      ? board?.querySelector<HTMLElement>(`[data-card-id="${presentationCardId}"]`)
      : null;
    if (!board || !card || !cardElement || typeof cardElement.animate !== "function" || camera.zoom <= 0) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

    const boardRect = snapshotRect(board.getBoundingClientRect());
    const focusWidth = Math.min(card.width, boardRect.width);
    const focusRect: RectSnapshot = {
      left: boardRect.left + (boardRect.width - focusWidth) / 2,
      top: boardRect.top,
      width: focusWidth,
      height: boardRect.height,
    };
    const canvasRect: RectSnapshot = {
      left: boardRect.left + camera.x + card.x * camera.zoom,
      top: boardRect.top + camera.y + card.y * camera.zoom,
      width: card.width * camera.zoom,
      height: card.height * camera.zoom,
    };
    const oldRect = presentation === "focus" ? canvasRect : focusRect;
    const localScale = presentation === "focus" ? 1 : camera.zoom;
    const newRect = snapshotRect(cardElement.getBoundingClientRect());
    if (newRect.width <= 0 || newRect.height <= 0) return;

    const localTranslateX = (oldRect.left - newRect.left) / localScale;
    const localTranslateY = (oldRect.top - newRect.top) / localScale;
    const scale = oldRect.width / newRect.width;
    const animation = cardElement.animate(
      [
        {
          transformOrigin: "0 0",
          transform: `translate(${localTranslateX}px, ${localTranslateY}px) scale(${scale})`,
        },
        { transformOrigin: "0 0", transform: "none" },
      ],
      { duration: PRESENTATION_TRANSITION_MS, easing: PRESENTATION_TRANSITION_EASING, fill: "both" },
    );
    presentationAnimationRef.current = animation;
    void animation.finished.then(() => {
      if (presentationAnimationRef.current !== animation) return;
      presentationAnimationRef.current = null;
      animation.cancel();
    }).catch(() => undefined);
  }, [camera, cards, presentation, presentationCardId, presentationTransitioning]);

  useEffect(() => {
    const board = boardRef.current;
    if (presentation !== "focus" || !presentationCardId || !board || typeof ResizeObserver !== "function") return;
    let boardWidth = board.clientWidth;
    const follow = (previousBoardWidth: number) => {
      const card = getCanvasCards().find((candidate) => candidate.id === presentationCardId);
      const width = card ? followFocusBoardWidth(card.width, previousBoardWidth, boardWidth) : null;
      if (card && width !== null) resizeCard(card.id, width, card.height);
    };
    follow(boardWidth);
    const observer = new ResizeObserver(() => {
      const previousBoardWidth = boardWidth;
      boardWidth = board.clientWidth;
      follow(previousBoardWidth);
    });
    observer.observe(board);
    return () => observer.disconnect();
  }, [presentation, presentationCardId]);

  useLayoutEffect(() => {
    const board = boardRef.current;
    if (!primaryUrl || !board) return;
    if (activatedPrimaryUrlRef.current === primaryUrl && cards.length > 0) return;
    if (board.clientWidth === 0 && typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(() => {
        if (board.clientWidth === 0) return;
        observer.disconnect();
        setBoardMeasured(true);
      });
      observer.observe(board);
      return () => observer.disconnect();
    }
    activatedPrimaryUrlRef.current = primaryUrl;
    if (pageSurface && presentation !== "focus") setCanvasPresentation("focus");
    const viewport = {
      width: board.clientWidth,
      height: board.clientHeight,
    };
    const inFocus = pageSurface || presentation === "focus";
    const seedingDemo = runtimeConfig.demo === true && !demoSeededRef.current;
    const restoredDemoPage = seedingDemo
      && (runtimeConfig.demoPages ?? []).some((route) => new URL(route, primaryUrl).href === primaryUrl);
    const primaryCard = activateIframeWorkspace(restoredDemoPage ? new URL("/", primaryUrl).href : primaryUrl, viewport, {
      replaceActiveCard: inFocus && runtimeConfig.demo !== true,
      preserveIterationFocus: !livePage,
      fillBoardWidth: inFocus,
    });
    if (livePage) {
      // Going back to the page of the app brings back how it was left, and the live page is always in focus.
      setCanvasPresentation("focus", { animate: false });
      liveCardIdRef.current = primaryCard?.id ?? null;
    }
    if (primaryCard && cards.length === 0 && runtimeConfig.demo !== true) {
      setBoardCamera({
        x: 40, y: 120,
        zoom: Math.max(MIN_CAMERA_ZOOM, Math.min(0.9, (viewport.width - 80) / primaryCard.width, (viewport.height - 160) / primaryCard.height)),
      });
    }
    if (runtimeConfig.demo === true && primaryCard && !demoSeededRef.current) {
      demoSeededRef.current = true;
      const demoPages = runtimeConfig.demoPages ?? [];
      const demoCardLabels = runtimeConfig.demoCardLabels ?? [];
      const orderedDemoCards = demoCardLabels.length > 0;
      const seededCards: CanvasCardData[] = [];
      let restoredCard: CanvasCardData | null = null;
      const demoCardWidth = primaryCard.width;
      let nextX = 0;
      for (const [index, route] of demoPages.entries()) {
        const url: URL = new URL(route, primaryUrl);
        if (url.origin !== window.location.origin) continue;
        const card = activateIframeWorkspace(url.href, viewport, { undoable: false });
        if (!card) continue;
        resizeCard(card.id, demoCardWidth, 900);
        seededCards.push(card);
        if (restoredDemoPage && url.href === primaryUrl) restoredCard = card;
        if (!orderedDemoCards) {
          setCardPosition(card.id, nextX, 0);
          nextX += demoCardWidth + CARD_GAP;
        }
        if (orderedDemoCards && demoCardLabels[index]) {
          updateCardTitle(card.id, demoCardLabels[index]);
        }
      }
      if (orderedDemoCards) {
        resizeCard(primaryCard.id, demoCardWidth, primaryCard.height);
        let layoutX = 0;
        const orderedCardIds = new Set([...seededCards.map((card) => card.id), primaryCard.id]);
        for (const cardId of orderedCardIds) {
          const card = getCanvasCards().find((candidate) => candidate.id === cardId);
          if (!card) continue;
          setCardPosition(card.id, layoutX, 0);
          layoutX += card.width + CARD_GAP;
        }
        const primaryLabel = demoCardLabels[demoPages.length];
        if (primaryLabel) updateCardTitle(primaryCard.id, primaryLabel);
      }
      focusCard((restoredCard ?? primaryCard).id);
    }
  }, [primaryUrl, cards.length, pageSurface, presentation, boardMeasured, runtimeConfig.demo, runtimeConfig.demoPages, runtimeConfig.demoCardLabels]);

  useEffect(() => {
    if (pageSurface) return;
    if (primaryUrl && activatedPrimaryUrlRef.current !== primaryUrl) return;
    const activeCardId = selectedCardId ?? focusedCardId ?? cards[0]?.id;
    const activeCard = cards.find((card) => card.id === activeCardId);
    if (!activeCard || activeCard.content.kind === "component") return;
    mirrorEditorAddress(contentSourceUrl(activeCard.content));
  }, [cards, focusedCardId, primaryUrl, selectedCardId]);

  const commentCursor = interactionTool === "comment" ? createCommentCursor(boardRef.current) : null;
  const desiredRendererState = useMemo(
    () => rendererDesiredState({
      open: inspectorOpen,
      interactionsEnabled: rendererInteractionsEnabled,
      cursor: rendererCursor,
      commentCursor,
      spaceHeld,
      boardGestures: presentation === "canvas",
      zoomGestures: !pageSurface || livePage !== null,
      appInteractive,
      linkPreviews: linksOpenInCards,
      debugView: activeDebugView,
    }),
    [activeDebugView, appInteractive, commentCursor, inspectorOpen, linksOpenInCards, pageSurface, presentation, rendererCursor, rendererInteractionsEnabled, spaceHeld],
  );
  const desiredRendererStateRef = useRef(desiredRendererState);
  desiredRendererStateRef.current = desiredRendererState;

  useEffect(() => {
    sendRendererStateToAll(desiredRendererState);
  }, [desiredRendererState]);

  useEffect(() => startPageRest(), []);

  useEffect(() => {
    if (!activeDebugView.xray) clearFramesExploded();
  }, [activeDebugView.xray]);

  // Keep the board composited while wheeling, then repaint crisply once settled; frames ignore the pointer until then.
  const markWheelGesture = useCallback(() => {
    const content = boardContentRef.current;
    if (!content) return;
    cameraStepAnimationRef.current?.cancel();
    content.dataset.wheeling = "true";
    if (wheelSettleTimerRef.current !== null) window.clearTimeout(wheelSettleTimerRef.current);
    wheelSettleTimerRef.current = window.setTimeout(() => {
      wheelSettleTimerRef.current = null;
      delete content.dataset.wheeling;
    }, WHEEL_SETTLE_MS);
  }, []);

  useEffect(() => () => {
    if (wheelSettleTimerRef.current !== null) window.clearTimeout(wheelSettleTimerRef.current);
  }, []);

  const zoomAtPointer = useCallback((point: { x: number; y: number }, deltaY: number) => {
    const board = boardRef.current;
    if (!board) return;
    markWheelGesture();
    setBoardCamera(zoomCameraAtPointer(
      getBoardCamera(),
      point,
      board.getBoundingClientRect(),
      deltaY,
    ));
  }, [markWheelGesture]);

  const wheelZoomFromFocus = useCallback((point: { x: number; y: number }, deltaY: number) => {
    if (livePage) {
      if (!sketchActive) livePage.openCanvas({ kind: "wheel", point, deltaY });
      return;
    }
    const board = boardRef.current;
    // One pinch is many events, so going back on the first would zoom the page that comes after it.
    if (!board || sketchActive || getActivePage() === COMPONENTS_PAGE) return;
    // Wheel events can outrun the re-render that hands the gesture to the Canvas handlers.
    if (getCanvasPresentation() === "focus") {
      batchCanvasChanges(() => {
        const focused = focusFrameLeavingForCanvas(board);
        if (focused) {
          setBoardCamera({ x: (board.clientWidth - focused.width) / 2 - focused.card.x, y: -focused.card.y, zoom: 1 });
        }
        setCanvasPresentation("canvas", { animate: false });
      });
    }
    zoomAtPointer(point, deltaY);
  }, [livePage, sketchActive, zoomAtPointer]);

  const panCanvasByWheel = useCallback((deltaX: number, deltaY: number) => {
    if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return;
    markWheelGesture();
    const camera = getBoardCamera();
    setBoardCamera({ ...camera, x: camera.x - deltaX, y: camera.y - deltaY });
  }, [markWheelGesture]);

  useEffect(() => (runtimeConfig.componentSheet ? mirrorAppRootIntoSheets() : undefined), [runtimeConfig.componentSheet]);

  useEffect(() => {
    const board = boardRef.current;
    setBoardViewportProvider(() => (board && board.clientWidth > 0 ? { width: board.clientWidth, height: board.clientHeight } : null));
    const observer = board && typeof ResizeObserver === "function" ? new ResizeObserver(refreshFrameActivity) : null;
    if (board) observer?.observe(board);
    return () => {
      observer?.disconnect();
      setBoardViewportProvider(null);
    };
  }, []);

  const fitCanvasToBoard = useCallback(() => {
    const board = boardRef.current;
    fitAllCards(board ? { width: board.clientWidth, height: board.clientHeight } : undefined);
  }, []);

  const startPanning = useCallback((point: { x: number; y: number }) => {
    if (panningRef.current) return;
    panningRef.current = true;
    setBoardCursorClass("is-grabbing");
    panOriginRef.current = point;
    const current = getBoardCamera();
    cameraAtPanStartRef.current = { x: current.x, y: current.y };
  }, []);

  const movePanning = useCallback((point: { x: number; y: number }) => {
    if (!panningRef.current) return;
    const cameraAtStart = cameraAtPanStartRef.current;
    const current = getBoardCamera();
    setBoardCamera({
      x: cameraAtStart.x + point.x - panOriginRef.current.x,
      y: cameraAtStart.y + point.y - panOriginRef.current.y,
      zoom: current.zoom,
    });
  }, []);

  const endPanning = useCallback(() => {
    if (!panningRef.current) return;
    panningRef.current = false;
    setBoardCursorClass(spaceHeldRef.current ? "is-grabbable" : "");
  }, []);

  const stopPanMode = useCallback(() => {
    updateSpaceHeld(false);
    endPanning();
    setBoardCursorClass("");
  }, [endPanning, updateSpaceHeld]);

  const leaveViewTool = useCallback(() => {
    if (selectedTool !== "debug") return;
    setInteractionTool("design");
    stopPanMode();
  }, [selectedTool, stopPanMode]);

  const handleToolChange = useCallback((nextTool: CanvasInteractionTool, source: "pointer" | "keyboard" = "pointer") => {
    if ((nextTool === "select" || nextTool === "debug") && selectedTool === nextTool) {
      setInteractionTool("design");
      stopPanMode();
      return;
    }
    if (nextTool === "select") {
      setSelectedElement(null);
    }

    if (nextTool === "sketch") {
      if (!sketchEnabled) return;
      const hostElement = canvasFrameHost(getActiveCanvasFrame());
      if (!hostElement) return;
      stopPanMode();
      setInteractionTool(nextTool);
      startSketch(hostElement, { viaKeyboard: source === "keyboard" });
      return;
    }

    if (sketchActive) cancelSketchInteraction();

    setInteractionTool(nextTool);
    stopPanMode();
  }, [selectedTool, sketchActive, sketchEnabled, stopPanMode]);

  const handleToolShortcut = useCallback((code: string, nextTool: CanvasInteractionTool) => {
    const view = inspectionViewForCode(code);
    if (view) {
      const [get, set] = view === "outlines" ? [getOutlinesView, setOutlinesView] : [getExplodeView, setExplodeView];
      set(selectedTool === "debug" ? !get() : true);
      if (selectedTool !== "debug") handleToolChange("debug", "keyboard");
      return;
    }
    handleToolChange(nextTool, "keyboard");
  }, [handleToolChange, selectedTool]);

  useEffect(() => () => setCommentToolActive(false), []);

  useEffect(() => {
    if (selectedTool === "debug") return;
    setExplodeView(false);
    setAnimationSpeed(MAX_ANIMATION_SPEED);
    setAnimationsPaused(false);
  }, [selectedTool]);

  const wasInspectorOpenRef = useRef(inspectorOpen);
  useEffect(() => {
    const opened = inspectorOpen && !wasInspectorOpenRef.current;
    wasInspectorOpenRef.current = inspectorOpen;
    if (opened && selectedTool === "select") setInteractionTool("design");
  }, [inspectorOpen, selectedTool]);

  useEffect(() => {
    setAppToolActive(appInteractive);
    return () => setAppToolActive(false);
  }, [appInteractive]);

  useEffect(() => {
    setCommentToolActive(commentToolActive);
    if (temporaryAppInteraction) stopPanMode();
  }, [commentToolActive, temporaryAppInteraction, stopPanMode]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code === APP_INTERACTION_KEY && !event.shiftKey && !event.repeat && !isEditableEvent(event)) setTemporaryAppInteraction(true);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === APP_INTERACTION_KEY) setTemporaryAppInteraction(false);
    };
    const onBlur = () => {
      if (!document.hasFocus()) setTemporaryAppInteraction(false);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") setTemporaryAppInteraction(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
      setTemporaryAppInteraction(false);
    };
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (isEditableEvent(event)) return;
      if (event.key === "Escape") leaveViewTool();
      const nextTool = canvasToolForEvent(event);
      if (!nextTool || (nextTool === "sketch" && !sketchAvailable)) return;
      if (nextTool === "sketch" && sketchActive) return;
      if (sketchActive && inspectionViewForCode(event.code) === "outlines") return;
      claimShortcutKey(event);
      handleToolShortcut(event.code, nextTool);
    }

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [handleToolShortcut, leaveViewTool, sketchActive, sketchAvailable]);

  const easeBoardCamera = useCallback((next: CanvasCamera) => {
    const content = boardContentRef.current;
    const from = content ? getComputedStyle(content).transform : "none";
    cameraStepAnimationRef.current?.cancel();
    cameraStepAnimationRef.current = null;
    setBoardCamera(next);
    if (!content || typeof content.animate !== "function" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const camera = getBoardCamera();
    cameraStepAnimationRef.current = content.animate([
      { transform: from },
      { transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})` },
    ], CAMERA_STEP_ANIMATION);
  }, []);

  const handleZoomStep = useCallback((direction: -1 | 1) => {
    if (sketchActive) return;
    if (livePage) {
      livePage.openCanvas({ kind: "step", direction });
      return;
    }
    const board = boardRef.current;
    if (getActivePage() === COMPONENTS_PAGE) {
      if (direction < 0) leaveComponent();
      return;
    }
    if (presentation === "focus") {
      batchCanvasChanges(() => {
        const focused = board ? focusFrameLeavingForCanvas(board) : null;
        if (board && focused) {
          const { card, width } = focused;
          const zoom = direction < 0 ? FOCUS_EXIT_ZOOM : adjacentCanvasZoomLevel(1, 1) ?? 1;
          setBoardCamera({
            x: board.clientWidth / 2 - (card.x + width / 2) * zoom,
            y: (board.clientHeight / 2) * (1 - zoom) - card.y * zoom,
            zoom,
          });
        }
        setCanvasPresentation("canvas");
      });
      return;
    }
    const camera = getBoardCamera();
    const nextZoom = adjacentCanvasZoomLevel(camera.zoom, direction);
    if (nextZoom === null || !board) return;
    easeBoardCamera(zoomCameraAbout(camera, nextZoom, { x: board.clientWidth / 2, y: board.clientHeight / 2 }));
  }, [easeBoardCamera, livePage, presentation, sketchActive]);

  useEffect(() => {
    if (pageSurface) return;
    function onKeyDown(event: KeyboardEvent): void {
      const direction = canvasZoomStepForEvent(event);
      if (direction === null) return;
      event.preventDefault();
      event.stopPropagation();
      handleZoomStep(direction);
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [handleZoomStep, pageSurface]);

  // Whatever else is opened, a component, a design or another frame, is on the canvas.
  useEffect(() => {
    if (!livePage || !liveCardIdRef.current || cards.length === 0) return;
    // Read now: the page may have been put in focus since this render.
    const openCardId = getSelectedCardId() ?? getFocusedCardId() ?? liveCardIdRef.current;
    if (getCanvasPresentation() === "canvas" || openCardId !== liveCardIdRef.current) livePage.openCanvas({ kind: "show" });
  }, [cards.length, focusedCardId, livePage, presentation, selectedCardId]);

  const editorBoard: CanvasEditorBoard = {
    cover({ width, height }) {
      const board = boardRef.current;
      const card = getCanvasCards().find(({ id }) => id === (getSelectedCardId() ?? getFocusedCardId()));
      if (!board || !card || cardPage(card) !== MAIN_PAGE) return;
      const { left, top } = board.getBoundingClientRect();
      batchCanvasChanges(() => {
        // As large as the page it takes over from, as long as that covers nothing.
        const grown = { ...card, width, height };
        const others = getPageCards(MAIN_PAGE).filter((other) => other.id !== card.id);
        if ((card.width !== width || card.height !== height) && !others.some((other) => overlaps(grown, other))) resizeCard(card.id, width, height);
        setBoardCamera({ x: -left - card.x, y: -top - card.y, zoom: 1 });
        setCanvasPresentation("canvas", { animate: false });
      });
    },
    request(request) {
      const board = boardRef.current;
      if (!board || request.kind === "show") return;
      if (request.kind === "wheel") {
        zoomAtPointer(request.point, request.deltaY);
        return;
      }
      const card = getCanvasCards().find(({ id }) => id === (getSelectedCardId() ?? getFocusedCardId()));
      if (request.direction > 0 || !card) {
        handleZoomStep(request.direction);
        return;
      }
      const zoom = Math.max(MIN_CAMERA_ZOOM, Math.min(FOCUS_EXIT_ZOOM, (board.clientWidth - 80) / card.width, (board.clientHeight - 160) / card.height));
      easeBoardCamera({
        x: board.clientWidth / 2 - (card.x + card.width / 2) * zoom,
        y: board.clientHeight / 2 - (card.y + card.height / 2) * zoom,
        zoom,
      });
    },
  };
  const editorBoardRef = useRef(editorBoard);
  editorBoardRef.current = editorBoard;
  useLayoutEffect(() => {
    if (!getCanvasEditorHost()) return;
    return provideCanvasEditorBoard({
      cover: (size) => editorBoardRef.current.cover(size),
      request: (request) => editorBoardRef.current.request(request),
    });
  }, []);

  const zoomToActualSize = useCallback(() => {
    const board = boardRef.current;
    if (presentation !== "canvas" || sketchActive || !board) return;
    easeBoardCamera(zoomCameraAbout(getBoardCamera(), 1, { x: board.clientWidth / 2, y: board.clientHeight / 2 }));
  }, [easeBoardCamera, presentation, sketchActive]);

  const showCanvas = useCallback(() => {
    handleZoomStep(-1);
  }, [handleZoomStep]);

  const showFocus = useCallback((cardId: string) => {
    focusCard(cardId);
    setCanvasPresentation("focus");
  }, []);

  const showFocusForActiveCard = useCallback(() => {
    const cardId = getSelectedCardId() ?? getFocusedCardId() ?? getCanvasCards()[0]?.id;
    if (cardId) showFocus(cardId);
  }, [showFocus]);

  const duplicateDesign = useCallback((cardId: string, dragged?: { x: number; y: number }) => {
    const duplicate = addLinkedFrame(cardId, dragged);
    if (!duplicate) return;
    setSelectedElement(null);
    if (dragged) return duplicate.id;
    setCanvasPresentation("canvas");
    const board = boardRef.current;
    focusCanvasCards([duplicate.id], board ? { width: board.clientWidth, height: board.clientHeight } : undefined);
    return duplicate.id;
  }, []);

  const createIteration = useCallback(async (cardId: string, position?: { x: number; y: number }) => {
    const iteration = await createWorkspaceIteration(cardId, position);
    setSelectedElement(null);
    const board = boardRef.current;
    if (board && !position) focusCanvasCards([iteration.id], { width: board.clientWidth, height: board.clientHeight });
    return iteration.id;
  }, []);

  useEffect(() => {
    if (!sketchActive && interactionTool === "sketch") {
      setInteractionTool("design");
    }
  }, [interactionTool, sketchActive]);

  useLayoutEffect(() => {
    if (presentation !== "focus") return;
    endPanning();
    updateSpaceHeld(false);
    setBoardCursorClass("");
  }, [endPanning, presentation, updateSpaceHeld]);

  useEffect(() => {
    const stopChanges = subscribeActiveDraftChanges(() => {
      projectToAllReadyCards();
    });
    const stopPreview = subscribeOriginalPreview(() => {
      projectToAllReadyCards();
    });
    return () => {
      stopChanges();
      stopPreview();
    };
  }, []);

  useEffect(() => {
    return subscribeCanvasRendererMessages(({ frame, message: msg }) => {
      const { identity } = frame;
      if (msg.type === "renderer-hello") return;
      if (msg.type === "app-interaction-modifier") {
        setTemporaryAppInteraction(msg.held === true);
        return;
      }
      if (msg.type === "link-preview") {
        if (!linksOpenInCards) return;
        if (!msg.url || !msg.rect) {
          scheduleLinkPreviewDismiss();
          return;
        }
        if (linkPreviewTimerRef.current !== null) {
          window.clearTimeout(linkPreviewTimerRef.current);
          linkPreviewTimerRef.current = null;
        }
        linkPreviewHoveredRef.current = false;
        setLinkPreview({ frame, url: msg.url, rect: msg.rect, point: msg.point ?? null });
        return;
      }
      if (isKeyboardShortcutMessage(msg, identity)) {
        if (msg.phase === "keydown") {
          if (msg.code === "Escape") {
            leaveViewTool();
            return;
          }
          const nextTool = canvasToolForCode(msg.code);
          const sketchOwnsKey = sketchActive && (nextTool === "sketch" || inspectionViewForCode(msg.code) === "outlines");
          if (nextTool && (nextTool !== "sketch" || sketchAvailable) && !sketchOwnsKey) handleToolShortcut(msg.code, nextTool);
        }
        return;
      }
      if (isDebugViewPhaseMessage(msg, identity)) {
        setFrameExploded(frame.cardId, msg.exploded && activeDebugViewRef.current.xray);
        return;
      }
      const syncActiveFrameUrl = (url: string): void => {
        if (getCanvasCards().some((card) => card.id === frame.cardId && card.content.kind !== "route")) return;
        const activeCardId = getSelectedCardId() ?? getFocusedCardId() ?? getCanvasCards()[0]?.id;
        if (!pageSurface && (activeCardId === frame.cardId || getCanvasCards().length === 1)) {
          mirrorEditorAddress(url);
        }
        updateCardUrl(frame.cardId, url);
      };
      if (isProjectionAppliedMessage(msg, identity)) {
        recordCanvasProjectionApplied(frame.cardId, msg.revision);
        verifyFrameEdits(frame.cardId, frame.document(), msg.revision);
        return;
      }
      if (isStructuralProjectionReportMessage(msg, identity)) {
        const plan = getCanonicalFrameProjection(frame.cardId, msg.revision);
        if (plan) recordCanvasStructuralProjectionReports(frame.cardId, msg.revision, msg.reports, plan);
        return;
      }
      if (isRenderedInstanceProjectionReportMessage(msg, identity)) {
        const plan = getCanonicalFrameProjection(frame.cardId, msg.revision);
        if (plan) recordCanvasRenderedInstanceProjectionReports(frame.cardId, msg.revision, msg.reports, plan);
        return;
      }
      if (isTextProjectionReportMessage(msg, identity)) {
        const plan = getCanonicalFrameProjection(frame.cardId, msg.revision);
        if (plan) recordCanvasTextProjectionReports(frame.cardId, msg.revision, msg.reports, plan);
        return;
      }
      if (msg.type === "frame-ready") {
        syncActiveFrameUrl(msg.url);
        setFrameExploded(frame.cardId, false);
        sendRendererState(frame, desiredRendererStateRef.current);
      }
      if (msg.type === "pan-modifier") {
        if (presentation !== "canvas") return;
        updateSpaceHeld(msg.spaceHeld);
        if (!panningRef.current) {
          setBoardCursorClass(msg.spaceHeld ? "is-grabbable" : "");
        }
        return;
      }
      if (msg.type === "wheel-pan") {
        if (presentation === "canvas" && !sketchActive && !appInteractive) panCanvasByWheel(msg.deltaX, msg.deltaY);
        return;
      }
      if (msg.type === "zoom-step") {
        handleZoomStep(msg.direction);
        return;
      }
      if (msg.type === "zoom") {
        if (sketchActive) return;
        const point = toViewportPoint(frame.viewport(), msg.point);
        if (presentation === "focus") wheelZoomFromFocus(point, msg.deltaY);
        else zoomAtPointer(point, msg.deltaY);
        return;
      }
      const pointInBoard = (point: { x: number; y: number }) => {
        const context = framePanContextRef.current;
        return context ? toViewportPoint(context, point) : null;
      };
      if (msg.type === "pan-start") {
        if (sketchActive) return;
        framePanContextRef.current = frame.viewport();
        const point = pointInBoard(msg.point);
        if (point) startPanning(point);
        return;
      }
      if (msg.type === "pan-move") {
        const point = pointInBoard(msg.point);
        if (point) movePanning(point);
        return;
      }
      if (msg.type === "pan-end") {
        framePanContextRef.current = null;
        endPanning();
        return;
      }
      if (msg.type === "frame-metadata") {
        const frameDocument = frame.document();
        if (frameDocument) disposeInlineTextEdit("route-disposed", frameDocument);
        if (msg.url) syncActiveFrameUrl(msg.url);
        dismissLinkPreview();
        return;
      }
      if (msg.type !== "navigation-intent") return;
      dismissLinkPreview();
      if (getCanvasCards().some((card) => card.id === frame.cardId && card.content.kind !== "route")) return;
      const normalized = normalizeUrl(msg.url);
      if (!normalized || normalized.origin !== window.location.origin) return;
      const frameDocument = frame.document();
      if (frameDocument) disposeInlineTextEdit("route-disposed", frameDocument);
    });
  }, [appInteractive, dismissLinkPreview, endPanning, handleToolShortcut, handleZoomStep, interactionTool, leaveViewTool, linksOpenInCards, panCanvasByWheel, inspectorOpen, movePanning, presentation, rendererCursor, rendererInteractionsEnabled, scheduleLinkPreviewDismiss, selectedTool, sketchActive, sketchAvailable, startPanning, updateSpaceHeld, wheelZoomFromFocus, zoomAtPointer]);

  useEffect(() => {
    if (!hasFitAllRan()) {
      if (!fitAllScheduledRef.current) {
        fitAllScheduledRef.current = true;
        requestAnimationFrame(() => {
          fitCanvasToBoard();
          fitAllScheduledRef.current = false;
        });
      }
    }
  }, [cards.length, inspectorOpen, fitCanvasToBoard]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent): void {
      if (presentation !== "canvas" || sketchActive) return;
      if (!appInteractive && (e.key === "Delete" || e.key === "Backspace") && !isEditableEvent(e)) {
        if (e.defaultPrevented || getSelectedElements().length > 0) return;
        const selectedCardId = getSelectedCardId();
        if (!selectedCardId || !canRemoveCanvasCard(selectedCardId)) return;
        e.preventDefault();
        removeFrame(selectedCardId);
        return;
      }
      if (e.code === "Space" && !e.repeat) {
        if (isEditableEvent(e)) return;
        e.preventDefault();
        updateSpaceHeld(true);
        if (!panningRef.current) {
          setBoardCursorClass("is-grabbable");
        }
      }
    }

    function onKeyUp(e: KeyboardEvent): void {
      if (e.code === "Space") {
        updateSpaceHeld(false);
        if (!panningRef.current) {
          setBoardCursorClass(spaceHeldRef.current ? "is-grabbable" : "");
        }
      }
    }

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [appInteractive, presentation, sketchActive, updateSpaceHeld]);

  const handleBoardClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (presentation !== "canvas" || sketchActive || spaceHeldRef.current || panningRef.current) return;
    if (event.target === event.currentTarget
      || (event.target instanceof HTMLElement && event.target.dataset.test === "canvas-board-content")) {
      setSelectedElement(null);
      deselectCard();
    }
  }, [presentation, sketchActive]);

  const handleBoardPointerDown = useCallback((e: React.PointerEvent) => {
    if (presentation !== "canvas" || sketchActive) return;
    if (panningRef.current) return;

    if (!spaceHeldRef.current) return;

    e.preventDefault();
    e.stopPropagation();
    startPanning({ x: e.clientX, y: e.clientY });

    // SAFETY: pointerdown targets are HTMLElements in the workspace DOM.
    (e.target as HTMLElement).setPointerCapture(e.pointerId);

    function onMove(ev: PointerEvent): void {
      movePanning({ x: ev.clientX, y: ev.clientY });
    }

    function onUp(): void {
      endPanning();
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    }

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, [endPanning, movePanning, presentation, sketchActive, startPanning]);

  useEffect(() => {
    if (presentation !== "focus" || pageSurface) return;
    function handleFocusWheel(e: WheelEvent): void {
      if (!(e.ctrlKey || e.metaKey) || sketchActive) return;
      e.preventDefault();
      e.stopPropagation();
      wheelZoomFromFocus({ x: e.clientX, y: e.clientY }, e.deltaY);
    }
    window.addEventListener("wheel", handleFocusWheel, { capture: true, passive: false });
    return () => window.removeEventListener("wheel", handleFocusWheel, { capture: true });
  }, [pageSurface, presentation, sketchActive, wheelZoomFromFocus]);

  useEffect(() => {
    if (presentation !== "canvas") return;

    function handleGlobalWheel(e: WheelEvent): void {
      const zoom = e.ctrlKey || e.metaKey;
      const board = boardRef.current;
      const path = e.composedPath();
      if (sketchActive && path.some((node) => node instanceof Element && node.closest(".panel"))) return;
      const overCommentPin = path.some((node) => node instanceof Element && node.matches(".comment-pin"));
      const overBoard = sketchActive || (board !== null && path.includes(board)) || overCommentPin;
      if (!zoom && (!board || !overBoard)) return;
      e.preventDefault();
      e.stopPropagation();
      if (zoom) zoomAtPointer({ x: e.clientX, y: e.clientY }, e.deltaY);
      else if (board) {
        const delta = wheelPanDelta(e, { width: board.clientWidth, height: board.clientHeight });
        panCanvasByWheel(delta.x, delta.y);
      }
    }

    window.addEventListener("wheel", handleGlobalWheel, { capture: true, passive: false });
    return () => window.removeEventListener("wheel", handleGlobalWheel, { capture: true });
  }, [presentation, sketchActive, panCanvasByWheel, zoomAtPointer]);

  useEffect(() => {
    if (presentation !== "canvas") return;
    const rootStyle = document.documentElement.style;
    const value = rootStyle.getPropertyValue("overscroll-behavior-x");
    const priority = rootStyle.getPropertyPriority("overscroll-behavior-x");
    rootStyle.setProperty("overscroll-behavior-x", "none");
    return () => {
      if (value) rootStyle.setProperty("overscroll-behavior-x", value, priority);
      else rootStyle.removeProperty("overscroll-behavior-x");
    };
  }, [presentation]);

  const renderCard = (card: CanvasCardData) => pageSurface ? (
    card.id === presentationCardId ? <PageCard key={card.id} card={card} documentOwner={inspectorSession} /> : null
  ) : (
    <PagedCard
      key={card.id}
      card={card}
      onOpenPage={cardPage(card) === activePage}
      presentation={presentation}
      presentationCard={card.id === presentationCardId}
      linkedToActive={linkedFrameIds.includes(card.id)}
      onShowFocus={showFocus}
      onDuplicate={duplicateDesign}
      onCreateIteration={canvasIterationsEnabled ? createIteration : undefined}
      documentOwner={inspectorSession}
    />
  );


  const linkPreviewViewport = linkPreview && linkPreview.frame.iframe.isConnected
    ? toViewportRect(linkPreview.frame.viewport(), linkPreview.rect)
    : null;
  const linkPointerViewport = linkPreview?.point
    ? toViewportPoint(linkPreview.frame.viewport(), linkPreview.point)
    : null;
  const boardBounds = boardRef.current?.getBoundingClientRect() ?? null;
  const linkPopoverAnchor: LinkPopoverAnchor | null = linkPreviewViewport
    ? { kind: "rect", rect: linkPreviewViewport }
    : linkPointerViewport
      ? { kind: "point", x: linkPointerViewport.x, y: linkPointerViewport.y }
      : null;
  const linkPopoverPosition = linkPopoverAnchor && boardBounds
    ? placeLinkPopover(linkPopoverAnchor, linkPopoverSize ?? { width: LINK_POPOVER_WIDTH, height: LINK_POPOVER_HEIGHT }, boardBounds)
    : null;

  return (
    <>
      <InspectorStyle testId="canvas-styles" css={WORKSPACE_STYLES} />
      <div
        className={`canvas-workspace${presentationTransitioning ? " is-presentation-transitioning" : ""}`}
        data-test="canvas-workspace"
        data-presentation={presentation}
        data-surface={pageSurface ? "page" : undefined}
        style={inspectorOpen ? PANEL_RESERVED_INSET : undefined}
      >
        <div
          className={`canvas-workspace__board ${boardCursorClass}${layoutTransitioning ? " is-layout-transitioning" : ""}`.trim()}
          data-test="canvas-board"
          ref={boardRef}
          style={{ cursor: boardCursor }}
          onPointerDown={handleBoardPointerDown}
          onClick={handleBoardClick}
        >
          {!primaryUrl ? (
            <div className="canvas-workspace__target-error" data-test="canvas-target-error">
              This editor URL does not identify an application page.
            </div>
          ) : null}
          <div
            ref={boardContentRef}
            className="canvas-workspace__board-content"
            style={{
              transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`,
              transformOrigin: "0 0",
              ...getCanvasChromeScaleVariables(presentation === "focus" ? 1 : camera.zoom),
            } as CSSProperties}
            data-test="canvas-board-content"
          >
            {!pageSurface && presentation === "canvas" ? <FlowBoardOverlay cards={pageCards} /> : null}
            {cards.map(renderCard)}
          </div>
        </div>
        {componentOpen ? <ComponentBackButton /> : null}
        {pageSurface ? null : <PageTransitionOverlay />}
        {linkPreview && linkPopoverPosition ? (
          <button
            type="button"
            ref={linkPopoverRef}
            className="canvas-link-popover popover-enter"
            data-test="canvas-link-popover"
            style={{ left: linkPopoverPosition.left, top: linkPopoverPosition.top }}
            onPointerEnter={keepLinkPreview}
            onPointerLeave={scheduleLinkPreviewDismiss}
            onClick={() => openLinkInNewFrame(linkPreview.url)}
          >
            <IconExternalLink size={14} stroke="var(--icon-stroke-width)" aria-hidden="true" />
            <span>Open in new frame</span>
          </button>
        ) : null}
      </div>
      <div
        className="canvas-toolbar__portal"
        data-sketching={sketchActive ? "true" : "false"}
        data-ui-hidden={inspectorOpen ? "false" : "true"}
        data-test="canvas-toolbar-portal"
        style={inspectorOpen ? PANEL_RESERVED_INSET : undefined}
      >
        {!sketchActive && inspectionBarActive ? <InspectionBar /> : null}
        <CanvasToolbar
          tool={interactionTool}
          sketchEnabled={sketchAvailable}
          onToolChange={handleToolChange}
          zoom={(pageSurface && !livePage) || componentOpen ? undefined : {
            presentation,
            zoom: camera.zoom,
            canZoomIn: presentation === "focus" || adjacentCanvasZoomLevel(camera.zoom, 1) !== null,
            canZoomOut: presentation === "focus" || adjacentCanvasZoomLevel(camera.zoom, -1) !== null,
            disabled: sketchActive || cards.length === 0,
            onZoomIn: () => handleZoomStep(1),
            onZoomOut: () => handleZoomStep(-1),
            onZoomToActualSize: zoomToActualSize,
            onFocus: showFocusForActiveCard,
            onCanvas: showCanvas,
          }}
        />
      </div>
    </>
  );
}
