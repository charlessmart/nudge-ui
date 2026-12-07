import {
  PROTOCOL_VERSION,
  getRendererIdentity,
  sendToParent,
  type ElementClickMessage,
  type ElementDeselectMessage,
  type ElementHoverMessage,
  type ElementMeasureStateMessage,
  type ElementDeleteMessage,
  type ElementNudgeMessage,
  type HistoryRequestMessage,
  type WrapRequestMessage,
  type InspectorToggleRequestMessage,
  type InspectorOpenRequestMessage,
  type KeyboardShortcutMessage,
  isKeyboardShortcutCode,
  type ElementDragEndMessage,
  type ElementDragMoveMessage,
  type ElementDragStartMessage,
  type InlineTextIntentMessage,
} from "./frameProtocol.ts";
import { readBorderWidths, readMargins } from "../overlay/overlayGeometry.ts";
import { installInteractionStyles } from "../overlay/interactionStyles.ts";
import { createFrameThrottle } from "../overlay/frameThrottle.ts";
import { createCidIndex } from "./rendererCidIndex.ts";
import { findRendererElement } from "./frameConnection.ts";
import { isNudgeUiDev } from "../runtime/devFlag.ts";
import { isEditableEvent, isInspectorToggleShortcut, isCopyPromptShortcut, isWrapShortcut } from "../shell/shortcuts.ts";
import { resolveSelectionTarget, selectionTargetMode } from "../selection/selectionTarget.ts";
import { escapeCssString } from "../projection/cssEscapes.ts";
import {
  APPLICATION_GESTURE_EVENTS,
  blockApplicationClick,
  blockApplicationGesture,
  isUserClick,
  keepsNativeInteraction,
} from "../overlay/clickPolicy.ts";
import { EMPTY_TEXT_PROJECTION_ATTR } from "../projection/textProjection.ts";
import { getResizeHandleAtPoint, RESIZE_HANDLE_SIZE, resizeCursor, type ResizeHandle } from "../overlay/resizeGestures.ts";
import {
  getElementSpacingAtPoint,
  getElementSpacingHandleAtPoint,
  toSpacingDescriptor,
  type SpacingDescriptor,
} from "../overlay/spacingGestures.ts";
import {
  COMMENT_CURSOR,
  INTERACTION_CURSOR_PROPERTY,
  SPACING_CURSOR_PROPERTY,
  registerSpacingCursorProperty,
  rendererCursorValue,
  type RendererCursor,
} from "../ui/customCursors.ts";
import { isInspectorUiEvent, isPageSurface } from "./pageSurface.ts";
import { NUDGE_UI_MOUNT_ID } from "../../transport/routes.ts";

const REACT_FIBER_KEY = /^__reactFiber\$/;
const REACT_INTERNAL_KEY = /^__reactInternalInstance\$/;
const HOVER_SCROLL_SETTLE_DELAY = 150;

function findFiber(el: HTMLElement): unknown {
  const keys = Object.keys(el);
  for (const key of keys) {
    if (REACT_FIBER_KEY.test(key) || REACT_INTERNAL_KEY.test(key)) {
      return Reflect.get(el, key);
    }
  }
  return undefined;
}

function getFiberInfo(el: HTMLElement) {
  const fiber = findFiber(el) as Record<string, unknown> | undefined;
  const src = el.getAttribute("data-src") ?? "";

  let file = "";
  let line = 0;
  let component = "Component";

  if (fiber) {
    let node: Record<string, unknown> | undefined = fiber;
    while (node) {
      const debugSource = node._debugSource as { fileName?: string; lineNumber?: number } | undefined;
      if (debugSource) {
        file = debugSource.fileName ?? "";
        line = debugSource.lineNumber ?? 0;
        break;
      }
      node = (node._debugOwner as Record<string, unknown> | undefined)
        ?? (node.return as Record<string, unknown> | undefined);
    }

    const fiberType = fiber.type as Record<string, unknown> | string | undefined;
    if (typeof fiberType === "string") {
      component = fiberType;
    } else if (fiberType && typeof fiberType === "object") {
      const displayName = (fiberType as Record<string, unknown>).displayName;
      if (typeof displayName === "string") {
        component = displayName;
      } else {
        const name = (fiberType as Record<string, unknown>).name;
        if (typeof name === "string") {
          component = name;
        }
      }
    }
  }

  if (!file) {
    const match = /^(.*):(\d+):(\d+)$/.exec(src);
    if (match) {
      file = match[1] ?? "";
      line = Number(match[2]) || 0;
    }
  }

  return { file, line, component, src };
}

export function buildSelector(el: HTMLElement): string {
  const cid = el.getAttribute("data-cid");
  if (cid) return `[data-cid="${escapeCssString(cid)}"]`;
  const tag = el.tagName.toLowerCase();
  const id = el.id ? `#${CSS.escape(el.id)}` : "";
  const classes = Array.from(el.classList).map((c) => `.${CSS.escape(c)}`).join("");
  return tag + id + classes;
}

let installed = false;
let sendProgrammaticClick: ((target: Element) => boolean) | null = null;

/** Selects the deepest identified element at `target` as if it were clicked; false when none applies. */
export function selectRendererElement(target: Element): boolean {
  return sendProgrammaticClick?.(target) ?? false;
}

const noopDisposal = (): void => undefined;

export function installRendererElementSelector(
  acceptsClick: (event: Event) => boolean = isUserClick,
): () => void {
  if (!isNudgeUiDev()) return noopDisposal;
  if (installed) return noopDisposal;
  installed = true;
  let removeInteractionStyles: (() => void) | null = installInteractionStyles();
  const listenerCleanup: Array<() => void> = [];
  let disposed = false;
  let interactionsSuspended = false;
  let scrolling = false;
  let scrollSettleTimer: number | null = null;
  let activeHoverElement: HTMLElement | null = null;
  /** A spacing or resize handle drag owns the pointer, so hovering reports nothing until it ends. */
  let suppressHoverDuringHandleDrag = false;
  /** The controller's single selection, which carries resize handles, and their drawn size in this document's px. */
  let resizeTarget: HTMLElement | null = null;
  let resizeHandleSize = RESIZE_HANDLE_SIZE;
  let lastHoverPoint: {
    x: number;
    y: number;
    mode: ReturnType<typeof selectionTargetMode>;
  } | null = null;

  function sendElementClick(el: HTMLElement, additive: boolean): boolean {
    lastSelected = el;
    const cid = el.getAttribute("data-cid")!;
    const selector = buildSelector(el);
    const { file, line, component, src } = getFiberInfo(el);
    const identity = getRendererIdentity();
    if (!identity) return false;

    const msg: ElementClickMessage = {
      type: "element-click",
      protocolVersion: PROTOCOL_VERSION,
      cid,
      selector,
      src,
      elementId: cidIndex.elementId(el),
      file,
      line,
      component,
      additive,
      ...identity,
    };

    sendToParent(msg);
    return true;
  }

  sendProgrammaticClick = (target) => {
    const el = resolveSelectionTarget(target, "deep");
    return el ? sendElementClick(el, false) : false;
  };

  function trackListener<E extends Event>(
    target: Document | Window,
    type: string,
    listener: (event: E) => void,
    options?: boolean | AddEventListenerOptions,
  ): void {
    const eventListener: EventListener = (event) => {
      if (isInspectorUiEvent(event)) return;
      listener(event as E);
    };
    target.addEventListener(type, eventListener, options);
    listenerCleanup.push(() => target.removeEventListener(type, eventListener, options));
  }

  const cidIndex = createCidIndex(document);
  const initialCursor = document.documentElement.style.getPropertyValue("cursor");
  const initialCursorPriority = document.documentElement.style.getPropertyPriority("cursor");
  const initialInteractionCursor = document.documentElement.style.getPropertyValue(INTERACTION_CURSOR_PROPERTY);
  const initialInteractionCursorPriority = document.documentElement.style.getPropertyPriority(INTERACTION_CURSOR_PROPERTY);
  let commentMode = false;
  let interactionCursor: RendererCursor = "design";
  let commentCursor = COMMENT_CURSOR;
  /** The last interaction state applied, so an unchanged re-send is a no-op. */
  let appliedInteractionState: string | null = null;
  /** Space is held for a board pan, which shows the drag cursor whatever the tool. */
  let panCursorHeld = false;
  let appliedInteractionCursor = rendererCursorValue("design");
  let appliedRootCursor: string | null = null;
  let spacingCursor: {
    targets: Array<{ element: HTMLElement; previousValue: string; previousPriority: string }>;
    appliedValue: string;
  } | null = null;

  function setInteractionCursor(cursor: RendererCursor): void {
    appliedInteractionCursor = rendererCursorValue(cursor, commentCursor);
    document.documentElement.style.setProperty(INTERACTION_CURSOR_PROPERTY, appliedInteractionCursor);
  }

  function restoreInteractionCursor(): void {
    if (document.documentElement.style.getPropertyValue(INTERACTION_CURSOR_PROPERTY) !== appliedInteractionCursor) return;
    if (initialInteractionCursor) {
      document.documentElement.style.setProperty(
        INTERACTION_CURSOR_PROPERTY,
        initialInteractionCursor,
        initialInteractionCursorPriority,
      );
    } else {
      document.documentElement.style.removeProperty(INTERACTION_CURSOR_PROPERTY);
    }
  }

  setInteractionCursor("design");

  // On the page surface the cursor travels in a non-inheriting custom property, so a handle hover restyles the one or two elements it names. Writing `cursor` restyles every descendant, and the root write restyles the whole document.
  const scopedSpacingCursor = isPageSurface() && registerSpacingCursorProperty();
  const spacingCursorProperty = scopedSpacingCursor ? SPACING_CURSOR_PROPERTY : "cursor";
  const spacingCursorPriority = scopedSpacingCursor ? "" : "important";

  function clearSpacingCursor(): void {
    const active = spacingCursor;
    spacingCursor = null;
    for (const target of active?.targets ?? []) {
      if (target.element.style.getPropertyValue(spacingCursorProperty) !== active!.appliedValue
        || target.element.style.getPropertyPriority(spacingCursorProperty) !== spacingCursorPriority) continue;
      if (target.previousValue) {
        target.element.style.setProperty(spacingCursorProperty, target.previousValue, target.previousPriority);
      } else {
        target.element.style.removeProperty(spacingCursorProperty);
      }
    }
    if (appliedRootCursor !== null
      && document.documentElement.style.getPropertyValue("cursor") === appliedRootCursor) {
      if (initialCursor) {
        document.documentElement.style.setProperty("cursor", initialCursor, initialCursorPriority);
      } else {
        document.documentElement.style.removeProperty("cursor");
      }
    }
    appliedRootCursor = null;
  }

  function setSpacingCursor(elements: readonly HTMLElement[], cursor: string): void {
    const unchanged = spacingCursor !== null
      && spacingCursor.targets.length === elements.length
      && spacingCursor.targets.every((target, index) => target.element === elements[index]);
    if (!unchanged) {
      clearSpacingCursor();
      spacingCursor = {
        targets: elements.map((element) => ({
          element,
          previousValue: element.style.getPropertyValue(spacingCursorProperty),
          previousPriority: element.style.getPropertyPriority(spacingCursorProperty),
        })),
        appliedValue: cursor,
      };
    } else {
      spacingCursor!.appliedValue = cursor;
    }
    for (const element of elements) element.style.setProperty(spacingCursorProperty, cursor, spacingCursorPriority);
    // The page surface names the element under the pointer, which is the root when the pointer is outside the body.
    if (scopedSpacingCursor) return;
    document.documentElement.style.setProperty("cursor", cursor, "important");
    appliedRootCursor = cursor;
  }

  function reportHover(pending: {
    element: HTMLElement;
    clear: boolean;
    point: { x: number; y: number } | null;
  }): void {
    const { clear } = pending;
    const identity = getRendererIdentity();
    if (!identity) return;

    // The selection's resize handles straddle its outline, so the pointer may be over its parent; they win over spacing.
    const resizeHandle = !commentMode && !clear && pending.point ? resizeHandleAtPoint(pending.point.x, pending.point.y) : null;
    if (resizeHandle && resizeTarget && pending.point) {
      setHandleCursor(resizeTarget, resizeCursor(resizeHandle), pending.point);
      activeHoverElement = resizeTarget;
      sendToParent(hoverMessageFor(resizeTarget, pending.point, null, null, identity));
      return;
    }

    // Only the handle hit starts a drag and changes the cursor; the area-wide match is purely visual.
    const elementSpacing = !commentMode && !clear && pending.point
      ? getElementSpacingAtPoint(document, pending.element, pending.point.x, pending.point.y)
      : null;
    // A margin belongs to a child of the hovered element; hovering it reports that child.
    const element = elementSpacing?.handle?.element ?? elementSpacing?.area?.element ?? pending.element;
    const spacing = elementSpacing?.handle?.element === element ? elementSpacing.handle : null;
    const hoverSpacing = elementSpacing?.area?.element === element ? elementSpacing.area : null;
    if (spacing && pending.point) {
      setHandleCursor(spacing.element, spacing.cursor, pending.point);
    } else {
      clearSpacingCursor();
    }
    activeHoverElement = clear ? null : element;
    sendToParent(hoverMessageFor(
      element,
      pending.point,
      spacing ? toSpacingDescriptor(spacing) : null,
      hoverSpacing ? toSpacingDescriptor(hoverSpacing) : null,
      identity,
      clear,
    ));
  }

  /**
   * A handle can lie over another element (a margin on its parent, a resize handle past the outline). Tracked elements
   * each carry their own cursor rule, so the element under the pointer needs the handle's cursor too.
   */
  function setHandleCursor(owner: HTMLElement, cursor: string, point: { x: number; y: number }): void {
    const underPointer = document.elementFromPoint?.(point.x, point.y);
    setSpacingCursor(underPointer instanceof HTMLElement && underPointer !== owner ? [owner, underPointer] : [owner], cursor);
  }

  function hoverMessageFor(
    element: HTMLElement,
    point: { x: number; y: number } | null,
    spacing: SpacingDescriptor | null,
    hoverSpacing: SpacingDescriptor | null,
    identity: NonNullable<ReturnType<typeof getRendererIdentity>>,
    clear = false,
  ): ElementHoverMessage {
    const rect = clear ? null : element.getBoundingClientRect();
    return {
      type: "element-hover",
      protocolVersion: PROTOCOL_VERSION,
      cid: element.getAttribute("data-cid")!,
      selector: buildSelector(element),
      src: element.getAttribute("data-src") ?? "",
      elementId: cidIndex.elementId(element),
      rect: rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null,
      margins: rect ? readMargins(element) : null,
      borders: rect ? readBorderWidths(element) : null,
      point,
      spacing,
      hoverSpacing,
      ...identity,
    };
  }

  function resizeHandleAtPoint(x: number, y: number): ResizeHandle | null {
    if (resizeTarget && !resizeTarget.isConnected) resizeTarget = null;
    return resizeTarget ? getResizeHandleAtPoint(resizeTarget, x, y, resizeHandleSize) : null;
  }

  const hoverUpdate = createFrameThrottle((pending: {
    element: HTMLElement;
    clear: boolean;
    point: { x: number; y: number } | null;
  }) => {
    if (disposed || scrolling || suppressHoverDuringHandleDrag) return;
    reportHover(pending);
  });

  function clearActiveHover(): void {
    hoverUpdate.cancel();
    clearSpacingCursor();
    const element = activeHoverElement;
    activeHoverElement = null;
    if (element) reportHover({ element, clear: true, point: null });
  }

  function resumeHoverAfterScroll(): void {
    scrollSettleTimer = null;
    scrolling = false;
    if (disposed || interactionsSuspended || suppressHoverDuringHandleDrag || !lastHoverPoint) return;
    const target = document.elementFromPoint?.(lastHoverPoint.x, lastHoverPoint.y);
    const element = resolveSelectionTarget(target, lastHoverPoint.mode);
    if (!element) return;
    hoverUpdate.schedule({
      element,
      clear: false,
      point: { x: lastHoverPoint.x, y: lastHoverPoint.y },
    });
  }

  function suppressHoverDuringScroll(): void {
    if (disposed || interactionsSuspended) return;
    scrolling = true;
    clearActiveHover();
    if (scrollSettleTimer !== null) window.clearTimeout(scrollSettleTimer);
    scrollSettleTimer = window.setTimeout(resumeHoverAfterScroll, HOVER_SCROLL_SETTLE_DELAY);
  }

  let measurePointerOverPage = false;
  let measureAltKey = false;

  function updateMeasureState(altKey: boolean, pointerOverPage: boolean): void {
    if (disposed) return;
    if (measureAltKey === altKey && measurePointerOverPage === pointerOverPage) return;
    measureAltKey = altKey;
    measurePointerOverPage = pointerOverPage;
    const identity = getRendererIdentity();
    if (!identity) return;
    const msg: ElementMeasureStateMessage = {
      type: "element-measure-state",
      protocolVersion: PROTOCOL_VERSION,
      altKey,
      pointerOverPage,
      ...identity,
    };
    sendToParent(msg);
  }

  trackListener<MouseEvent>(
    document,
    "mouseover",
    (event: MouseEvent) => {
      if (interactionsSuspended) return;
      updateMeasureState(event.altKey, true);
      // Like mousemove, a pressed pointer reports drag moves, not hovers.
      if (suppressHoverDuringHandleDrag || pendingDrag) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const el = resolveSelectionTarget(target, selectionTargetMode(event));
      if (!el) return;
      lastHoverPoint = { x: event.clientX, y: event.clientY, mode: selectionTargetMode(event) };
      if (scrolling) return;

      hoverUpdate.schedule({ element: el, clear: false, point: { x: event.clientX, y: event.clientY } });
    },
    true,
  );

  trackListener<Event>(window, "scroll", suppressHoverDuringScroll, true);

  let pendingDrag: {
    element: HTMLElement;
    point: { x: number; y: number };
    spacing: SpacingDescriptor | null;
    resize: ResizeHandle | null;
  } | null = null;
  let dragging = false;
  // The browser clicks the common ancestor after a drag; that click must not reselect the ancestor.
  let suppressClickAfterDrag = false;
  let lastDragPoint: { x: number; y: number } | null = null;
  let lastSelected: HTMLElement | null = null;

  trackListener<Event>(window, "nudge-ui:open", () => {
    const identity = getRendererIdentity();
    if (!identity) return;
    const message: InspectorOpenRequestMessage = {
      type: "inspector-open-request",
      protocolVersion: PROTOCOL_VERSION,
      ...identity,
    };
    sendToParent(message);
  });

  trackListener<MessageEvent>(window, "message", (event: MessageEvent) => {
    if (event.origin !== window.location.origin || event.source !== window.parent) return;
    const identity = getRendererIdentity();
    const message = event.data as Record<string, unknown> | null;
    if (!identity || !message
      || message.protocolVersion !== PROTOCOL_VERSION
      || message.projectId !== identity.projectId
      || message.workspaceId !== identity.workspaceId
      || message.cardId !== identity.cardId) return;
    if (message.type === "measure-modifier" && typeof message.altKey === "boolean") {
      updateMeasureState(message.altKey, measurePointerOverPage);
      return;
    }
    if (message.type === "resize-target") {
      const target = message.target;
      resizeTarget = typeof target === "object" && target !== null
        && "elementId" in target && typeof target.elementId === "string"
        && "cid" in target && typeof target.cid === "string"
        && "src" in target && typeof target.src === "string"
        ? findRendererElement(document, { elementId: target.elementId, cid: target.cid, src: target.src })
        : null;
      const size = message.handleSize;
      resizeHandleSize = typeof size === "number" && Number.isFinite(size) && size > 0 ? size : RESIZE_HANDLE_SIZE;
      return;
    }
    if (message.type === "pan-modifier" && typeof message.spaceHeld === "boolean") {
      panCursorHeld = message.spaceHeld;
      setInteractionCursor(panCursorHeld ? "drag" : interactionCursor);
      return;
    }
    if (message.type !== "inspector-interaction-state" || typeof message.open !== "boolean") return;
    const nextCommentCursor = typeof message.commentCursor === "string" ? message.commentCursor : commentCursor;
    const nextCursor: RendererCursor = message.cursor === "comment" ? "comment" : message.cursor === "drag" ? "drag" : "design";
    const interactionsEnabled = message.interactionsEnabled === undefined
      ? message.open
      : message.interactionsEnabled === true;
    // The controller re-sends its whole state whenever any part changes, so only a real change may interrupt a drag.
    const stateKey = JSON.stringify([message.open, interactionsEnabled, nextCursor, nextCommentCursor]);
    if (stateKey === appliedInteractionState) return;
    appliedInteractionState = stateKey;
    commentCursor = nextCommentCursor;
    interactionCursor = nextCursor;
    commentMode = interactionCursor === "comment";
    cancelActiveDrag();
    clearSpacingCursor();
    setInteractionCursor(panCursorHeld ? "drag" : interactionCursor);
    interactionsSuspended = !interactionsEnabled;
    if (message.open) {
      document.documentElement.setAttribute("data-nudge-ui-panel", "open");
    } else {
      document.documentElement.removeAttribute("data-nudge-ui-panel");
    }
    if (interactionsSuspended) {
      cancelActiveDrag();
      clearActiveHover();
      if (scrollSettleTimer !== null) window.clearTimeout(scrollSettleTimer);
      scrollSettleTimer = null;
      scrolling = false;
      updateMeasureState(false, false);
      removeInteractionStyles?.();
      removeInteractionStyles = null;
    } else {
      removeInteractionStyles ??= installInteractionStyles();
    }
  });

  const dragMoveUpdate = createFrameThrottle((drag: { point: { x: number; y: number }; shiftKey: boolean }) => {
    if (disposed) return;
    const identity = getRendererIdentity();
    if (!drag || !identity) return;
    const msg: ElementDragMoveMessage = {
      type: "element-drag-move",
      protocolVersion: PROTOCOL_VERSION,
      point: drag.point,
      shiftKey: drag.shiftKey,
      ...identity,
    };
    sendToParent(msg);
  });

  function sendDragEnd(point: { x: number; y: number } | null, cancelled: boolean, shiftKey = false): void {
    if (!dragging || !point) return;
    const identity = getRendererIdentity();
    if (!identity) return;
    const msg: ElementDragEndMessage = {
      type: "element-drag-end",
      protocolVersion: PROTOCOL_VERSION,
      point,
      shiftKey,
      ...(cancelled ? { cancelled: true } : {}),
      ...identity,
    };
    sendToParent(msg);
  }

  function cancelActiveDrag(): void {
    dragMoveUpdate.cancel();
    sendDragEnd(lastDragPoint, true);
    pendingDrag = null;
    dragging = false;
    suppressHoverDuringHandleDrag = false;
  }

  trackListener<MouseEvent>(document, "mousedown", (event: MouseEvent) => {
    if (interactionsSuspended) return;
    if (event.button !== 0 || commentMode || keepsNativeInteraction(event.target)) return;
    // A resize handle can sit just outside the selection, over an element (or page) that is not a selection target.
    const resize = resizeHandleAtPoint(event.clientX, event.clientY);
    if (resize && resizeTarget) {
      suppressHoverDuringHandleDrag = true;
      hoverUpdate.cancel();
      lastHoverPoint = null;
      lastSelected = resizeTarget;
      pendingDrag = { element: resizeTarget, point: { x: event.clientX, y: event.clientY }, spacing: null, resize };
      lastDragPoint = { x: event.clientX, y: event.clientY };
      return;
    }
    const element = resolveSelectionTarget(event.target, selectionTargetMode(event));
    if (!element) return;
    const spacingAffordance = getElementSpacingHandleAtPoint(document, element, event.clientX, event.clientY);
    const spacing = spacingAffordance ? toSpacingDescriptor(spacingAffordance) : null;
    if (spacing) {
      suppressHoverDuringHandleDrag = true;
      hoverUpdate.cancel();
      lastHoverPoint = null;
    }
    const identity = getRendererIdentity();
    // A spacing drag owns the gesture; padding and gaps are not editable text targets.
    if (identity && !spacing) {
      const emptyProjectionId = event.target instanceof Element
        ? event.target.closest(`[${EMPTY_TEXT_PROJECTION_ATTR}]`)?.getAttribute(EMPTY_TEXT_PROJECTION_ATTR) ?? undefined
        : undefined;
      const message: InlineTextIntentMessage = {
        type: "inline-text-intent",
        protocolVersion: PROTOCOL_VERSION,
        intent: emptyProjectionId && event.detail >= 2 ? "double-click" : "pointer-down",
        cid: element.getAttribute("data-cid")!,
        src: element.getAttribute("data-src") ?? "",
        elementId: cidIndex.elementId(element),
        point: { x: event.clientX, y: event.clientY },
        clickCount: event.detail,
        emptyProjectionId,
        ...identity,
      };
      sendToParent(message);
    }
    const owner = spacingAffordance?.element ?? element;
    lastSelected = owner;
    pendingDrag = {
      element: owner,
      point: { x: event.clientX, y: event.clientY },
      spacing,
      resize: null,
    };
    lastDragPoint = { x: event.clientX, y: event.clientY };
  }, true);

  for (const type of APPLICATION_GESTURE_EVENTS) {
    trackListener<Event>(document, type, (event: Event) => {
      if (interactionsSuspended || !acceptsClick(event) || keepsNativeInteraction(event.target)) return;
      blockApplicationGesture(event);
    }, true);
  }

  // Links, images and `draggable` elements start the browser's own drag-and-drop (the URL chip under the cursor),
  // which takes over the pointer so the inspector's element drag stops receiving `mousemove`.
  trackListener<DragEvent>(document, "dragstart", (event: DragEvent) => {
    if (interactionsSuspended || !acceptsClick(event) || keepsNativeInteraction(event.target)) return;
    event.preventDefault();
  }, true);

  trackListener<MouseEvent>(document, "mousemove", (event: MouseEvent) => {
    if (!pendingDrag) {
      if (interactionsSuspended) return;
      const target = event.target;
      // The inspector's own in-page controls are not part of the design, so they show no hover outline.
      if (keepsNativeInteraction(target)) {
        lastHoverPoint = null;
        clearActiveHover();
        return;
      }
      if (target instanceof Element) {
        const mode = selectionTargetMode(event);
        const element = resolveSelectionTarget(target, mode);
        if (element) {
          lastHoverPoint = { x: event.clientX, y: event.clientY, mode };
          if (scrolling) return;
          hoverUpdate.schedule({ element, clear: false, point: { x: event.clientX, y: event.clientY } });
        }
      }
      return;
    }
    // The primary button is up, so its mouseup went elsewhere (another window, a browser-owned drag): end the gesture
    // as cancelled instead of leaving a preview applied until the next drag.
    if ((event.buttons & 1) === 0) {
      cancelActiveDrag();
      return;
    }
    if (!dragging && Math.hypot(event.clientX - pendingDrag.point.x, event.clientY - pendingDrag.point.y) < 6) return;
    const identity = getRendererIdentity();
    if (!identity) return;
    event.preventDefault();
    const point = { x: event.clientX, y: event.clientY };
    lastDragPoint = point;
    if (!dragging) {
      dragging = true;
      const msg: ElementDragStartMessage = {
        type: "element-drag-start", protocolVersion: PROTOCOL_VERSION,
        cid: pendingDrag.element.getAttribute("data-cid")!, src: pendingDrag.element.getAttribute("data-src") ?? "",
        elementId: cidIndex.elementId(pendingDrag.element), point,
        startPoint: pendingDrag.point,
        spacing: pendingDrag.spacing,
        resize: pendingDrag.resize,
        shiftKey: event.shiftKey,
        ...identity,
      };
      sendToParent(msg);
    } else {
      dragMoveUpdate.schedule({ point, shiftKey: event.shiftKey });
    }
  }, true);

  function finishDrag(event: MouseEvent): void {
    dragMoveUpdate.cancel();
    // Pressing a resize handle without moving keeps the selection, rather than clicking whatever lies under it.
    if (dragging || pendingDrag?.resize) {
      suppressClickAfterDrag = true;
      window.setTimeout(() => { suppressClickAfterDrag = false; }, 0);
      event.preventDefault();
      const point = { x: event.clientX, y: event.clientY };
      lastDragPoint = point;
      sendDragEnd(point, false, event.shiftKey);
    }
    pendingDrag = null;
    dragging = false;
    suppressHoverDuringHandleDrag = false;
  }
  trackListener<MouseEvent>(document, "mouseup", finishDrag, true);

  function forwardKeyboardShortcut(event: KeyboardEvent, phase: "keydown" | "keyup"): boolean {
    // The controller's own window listeners already see page-surface keys.
    if (isPageSurface()) return false;
    const code = isKeyboardShortcutCode(event.code) ? event.code : null;
    if (!code) return false;
    if (code === "KeyS") {
      if (phase !== "keydown" || !isCopyPromptShortcut(event)) return false;
    } else if (code !== "Backslash" && code !== "Escape" && interactionsSuspended) {
      // Escape leaves the debug tools, which keep the app interactive and the renderer suspended.
      return false;
    }
    if (phase === "keydown") {
      if (code !== "KeyS" && (event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || isEditableEvent(event))) return false;
    } else if (code !== "Backslash") {
      return false;
    }
    const identity = getRendererIdentity();
    if (!identity) return false;
    const message: KeyboardShortcutMessage = {
      type: "keyboard-shortcut",
      protocolVersion: PROTOCOL_VERSION,
      phase,
      code,
      ...identity,
    };
    sendToParent(message);
    return phase === "keydown";
  }

  /**
   * Marks a tool or visibility shortcut as handled and keeps it from the app's own shortcuts, unless the app is in use
   * (the tools that leave it interactive suspend the renderer). `always` is for the chord that shows and hides the
   * inspector, which wins in every mode. Editing keys (arrows, Delete, Escape, undo) are only prevented, since the
   * renderer's own document-level listeners act on them too and a window-level stop would cut them off.
   */
  function claimKey(event: KeyboardEvent, always = false): void {
    event.preventDefault();
    if (always || !interactionsSuspended) event.stopPropagation();
  }

  // Must run before application capture handlers on the iframe document, which can stop the event.
  trackListener<KeyboardEvent>(window, "keydown", (event: KeyboardEvent) => {
    if (isEditableEvent(event)) return;
    // Escape is left to travel on: the renderer's own document listeners (Explode view's, say) act on it too.
    if (forwardKeyboardShortcut(event, "keydown")) {
      if (event.code === "Escape") event.preventDefault();
      else claimKey(event);
    }
    // On the page surface the controller's own window listeners already act on these keys; a message as well would
    // apply each one twice, so the hide shortcut toggled the panel shut and straight back open.
    if (isPageSurface()) {
      if (event.key === "Alt" && !interactionsSuspended) updateMeasureState(true, measurePointerOverPage);
      if (event.key === "Escape" || event.key === "Esc") {
        cancelActiveDrag();
        clearSpacingCursor();
        lastSelected = null;
      }
      return;
    }
    if (isInspectorToggleShortcut(event)) {
      const identity = getRendererIdentity();
      if (!identity) return;
      claimKey(event, true);
      const msg: InspectorToggleRequestMessage = {
        type: "inspector-toggle-request",
        protocolVersion: PROTOCOL_VERSION,
        ...identity,
      };
      sendToParent(msg);
      return;
    }
    if (interactionsSuspended) return;
    if (event.key === "Alt") updateMeasureState(true, measurePointerOverPage);
    const scrollKey = event.code === "Space"
      || event.key === "ArrowUp"
      || event.key === "ArrowDown"
      || event.key === "ArrowLeft"
      || event.key === "ArrowRight";
    if (scrollKey) event.preventDefault();
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
      const identity = getRendererIdentity();
      if (!identity) return;
      event.preventDefault();
      const msg: HistoryRequestMessage = {
        type: "history-request",
        protocolVersion: PROTOCOL_VERSION,
        action: event.shiftKey ? "redo" : "undo",
        ...identity,
      };
      sendToParent(msg);
      return;
    }
    if (isWrapShortcut(event)) {
      const identity = getRendererIdentity();
      if (!identity) return;
      event.preventDefault();
      const msg: WrapRequestMessage = { type: "wrap-request", protocolVersion: PROTOCOL_VERSION, ...identity };
      sendToParent(msg);
      return;
    }
    if (event.key === "Escape" || event.key === "Esc") {
      event.preventDefault();
      cancelActiveDrag();
      clearSpacingCursor();
      lastSelected = null;
      const identity = getRendererIdentity();
      if (!identity) return;
      const msg: ElementDeselectMessage = {
        type: "element-deselect",
        protocolVersion: PROTOCOL_VERSION,
        ...identity,
      };
      sendToParent(msg);
      return;
    }
    if (!lastSelected || commentMode) return;
    const identity = getRendererIdentity();
    if (!identity) return;
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      const msg: ElementDeleteMessage = {
        type: "element-delete", protocolVersion: PROTOCOL_VERSION,
        cid: lastSelected.getAttribute("data-cid")!, src: lastSelected.getAttribute("data-src") ?? "",
        elementId: cidIndex.elementId(lastSelected), ...identity,
      };
      sendToParent(msg);
      return;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown" && event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const msg: ElementNudgeMessage = {
      type: "element-nudge", protocolVersion: PROTOCOL_VERSION,
      cid: lastSelected.getAttribute("data-cid")!, src: lastSelected.getAttribute("data-src") ?? "",
      elementId: cidIndex.elementId(lastSelected), key: event.key, ...identity,
    };
    sendToParent(msg);
  }, true);

  trackListener<KeyboardEvent>(window, "keyup", (event: KeyboardEvent) => {
    forwardKeyboardShortcut(event, "keyup");
    if (event.key === "Alt") updateMeasureState(false, measurePointerOverPage);
  }, true);

  trackListener<Event>(window, "blur", () => {
    cancelActiveDrag();
    updateMeasureState(false, false);
  });

  trackListener<MouseEvent>(
    document,
    "mouseout",
    (event: MouseEvent) => {
      if (interactionsSuspended) return;
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const related = event.relatedTarget;
      if (!(related instanceof Node) || !document.contains(related)) {
        updateMeasureState(event.altKey, false);
        lastHoverPoint = null;
      }
      if (scrolling) return;
      if (related instanceof Node && (target.contains(related) || target === related)) return;

      const el = resolveSelectionTarget(target, selectionTargetMode(event));
      if (!el) return;

      // The inspector's mount sits in the page's body, but moving onto it, such as to grab the panel, leaves the page.
      const intoInspector = related instanceof Element && related.id === NUDGE_UI_MOUNT_ID;
      if (!intoInspector && resolveSelectionTarget(related, selectionTargetMode(event))) return;

      clearSpacingCursor();
      hoverUpdate.schedule({ element: el, clear: true, point: null });
    },
    true,
  );

  trackListener<MouseEvent>(
    document,
    "dblclick",
    (event: MouseEvent) => {
      if (interactionsSuspended || commentMode || keepsNativeInteraction(event.target)) return;
      const element = resolveSelectionTarget(event.target, selectionTargetMode(event));
      const identity = getRendererIdentity();
      if (!element || !identity) return;
      blockApplicationClick(event);
      const message: InlineTextIntentMessage = {
        type: "inline-text-intent",
        protocolVersion: PROTOCOL_VERSION,
        intent: "double-click",
        cid: element.getAttribute("data-cid")!,
        src: element.getAttribute("data-src") ?? "",
        elementId: cidIndex.elementId(element),
        point: { x: event.clientX, y: event.clientY },
        emptyProjectionId: event.target instanceof Element
          ? event.target.closest(`[${EMPTY_TEXT_PROJECTION_ATTR}]`)?.getAttribute(EMPTY_TEXT_PROJECTION_ATTR) ?? undefined
          : undefined,
        ...identity,
      };
      sendToParent(message);
    },
    true,
  );

  trackListener<MouseEvent>(
    document,
    "click",
    (event: MouseEvent) => {
      if (interactionsSuspended || !acceptsClick(event)) return;
      if (suppressClickAfterDrag) {
        suppressClickAfterDrag = false;
        blockApplicationClick(event);
        return;
      }
      const target = event.target;
      if (!(target instanceof Element) || keepsNativeInteraction(target)) return;

      // Design-tool clicks are editing gestures and must not reach the rendered application.
      const el = resolveSelectionTarget(target, selectionTargetMode(event));
      if (!el) {
        blockApplicationClick(event);
        return;
      }
      blockApplicationClick(event);
      sendElementClick(el, event.shiftKey);
    },
    true,
  );

  return () => {
    if (disposed) return;
    sendProgrammaticClick = null;
    cancelActiveDrag();
    disposed = true;
    installed = false;
    hoverUpdate.cancel();
    if (scrollSettleTimer !== null) window.clearTimeout(scrollSettleTimer);
    scrollSettleTimer = null;
    for (const cleanup of listenerCleanup) cleanup();
    listenerCleanup.length = 0;
    removeInteractionStyles?.();
    removeInteractionStyles = null;
    lastSelected = null;
    activeHoverElement = null;
    lastHoverPoint = null;
    scrolling = false;
    suppressHoverDuringHandleDrag = false;
    measurePointerOverPage = false;
    measureAltKey = false;
    document.documentElement.removeAttribute("data-nudge-ui-panel");
    clearSpacingCursor();
    restoreInteractionCursor();
  };
}
