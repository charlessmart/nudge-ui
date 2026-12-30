import { FLOW_REPLAYING_GLOBAL } from "../flows/replay.ts";
import {
  PROTOCOL_VERSION,
  clearRendererIdentity,
  getRendererIdentity,
  isRendererMessageFor,
  sendToParent,
  setRendererIdentity,
  type ParentReadyMessage,
  type BoardGestureStateMessage,
  type DebugViewPhaseMessage,
  type DebugViewStateMessage,
  type AnimationReplayMessage,
  type PageHoldStateMessage,
  type PageRestStateMessage,
} from "./frameProtocol.ts";
import type {
  FrameMetadataMessage,
  FrameReadyMessage,
  FrameRuntimeMessage,
  LinkPreviewMessage,
  LinkPreviewStateMessage,
  NavigationIntentMessage,
  PanEndMessage,
  PanModifierMessage,
  PanMoveMessage,
  PanStartMessage,
  RendererHelloMessage,
  ZoomMessage,
  ZoomStepMessage,
  WheelPanMessage,
} from "./frameProtocol.ts";
import { wheelPanDelta } from "./wheelPan.ts";
import { handleReplaceStyles, startRendererProjectionDiagnostics } from "./rendererStylesheet.ts";
import { findClosestAnchor, isEligibleNavigation, isLinkPreviewTarget } from "./linkEligibility.ts";
import { installRendererElementSelector, selectRendererElement } from "./rendererElementSelector.ts";
import { createFrameThrottle } from "../overlay/frameThrottle.ts";
import { isUserClick } from "../overlay/clickPolicy.ts";
import { isNudgeUiDev } from "../runtime/devFlag.ts";
import { getNudgeUiRuntimeConfig, subscribeNudgeUiRuntime } from "../runtime/runtimeConfig.ts";
import { APP_INTERACTION_KEY, canvasZoomStepForEvent } from "./keyboardShortcuts.ts";
import { isInspectorUiEvent, isPageSurface } from "./pageSurface.ts";
import { installPageHold } from "./pageHold.ts";
import { NUDGE_UI_MOUNT_ID } from "../../transport/routes.ts";
import { startReactComponentRuntime } from "../componentSemantics/react/runtime.ts";
import { disposeRuntimeIdentityClaims } from "../runtime/runtimeIdentityClaims.ts";
import { createPageAnimationSpeed } from "./pageAnimationSpeed.ts";
import { replayPageAnimations } from "./pageAnimationReplay.ts";
import { createRendererDebugView, isDocumentExploded } from "./rendererDebugView.ts";
import { isDebugViewState } from "./debugView.ts";

export interface RendererBootstrapHandle {
  teardown(): void;
}

export interface RendererBootstrapResources {
  readonly installElementSelector?: typeof installRendererElementSelector;
  readonly startProjectionDiagnostics?: typeof startRendererProjectionDiagnostics;
}

interface CancellableFrameThrottle {
  cancel(): void;
}

interface RendererBootstrapOwner {
  active: boolean;
  listenerRemovers: Array<() => void>;
  resourceDisposers: Array<() => void>;
  observers: MutationObserver[];
  timers: Set<number>;
  frameThrottles: CancellableFrameThrottle[];
  historyPatchRestorers: Array<() => void>;
  /**
   * Held so that they stay objects of this frame. Once collected, the editor can be the next to reach for them, and Chrome
   * then makes them the editor's: `documentElement instanceof Element` turns false here, and popups open off screen.
   */
  ownRoots: readonly Element[];
}

interface ActiveRendererBootstrap {
  owner: RendererBootstrapOwner;
  handle: RendererBootstrapHandle;
}

let activeRendererBootstrap: ActiveRendererBootstrap | null = null;

function ownsRendererBootstrap(owner: RendererBootstrapOwner): boolean {
  return owner.active && activeRendererBootstrap?.owner === owner;
}

function sendFrameReady(owner: RendererBootstrapOwner): void {
  if (!ownsRendererBootstrap(owner)) return;
  const identity = getRendererIdentity();
  if (!identity) return;
  const msg: FrameReadyMessage = {
    type: "frame-ready",
    protocolVersion: PROTOCOL_VERSION,
    url: window.location.href,
    title: document.title,
    runtime: getNudgeUiRuntimeConfig(),
    ...identity,
  };

  sendToParent(msg);
}

function sendFrameRuntime(owner: RendererBootstrapOwner): void {
  if (!ownsRendererBootstrap(owner)) return;
  const identity = getRendererIdentity();
  if (!identity) return;
  const message: FrameRuntimeMessage = {
    type: "frame-runtime",
    protocolVersion: PROTOCOL_VERSION,
    runtime: getNudgeUiRuntimeConfig(),
    ...identity,
  };
  sendToParent(message);
}

function sendFrameMetadata(owner: RendererBootstrapOwner): void {
  if (!ownsRendererBootstrap(owner)) return;
  const identity = getRendererIdentity();
  if (!identity) return;
  const msg: FrameMetadataMessage = {
    type: "frame-metadata",
    protocolVersion: PROTOCOL_VERSION,
    url: window.location.href,
    title: document.title,
    ...identity,
  };
  sendToParent(msg);
}

function observeFrameMetadata(owner: RendererBootstrapOwner): void {
  const onPopState = (): void => sendFrameMetadata(owner);
  window.addEventListener("popstate", onPopState);
  owner.listenerRemovers.push(() => window.removeEventListener("popstate", onPopState));

  const onHashChange = (): void => sendFrameMetadata(owner);
  window.addEventListener("hashchange", onHashChange);
  owner.listenerRemovers.push(() => window.removeEventListener("hashchange", onHashChange));

  for (const method of ["pushState", "replaceState"] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(history, method);
    const original = history[method];
    const patched = function (
      this: History,
      ...args: Parameters<typeof original>
    ): ReturnType<typeof original> {
      const result = original.apply(this, args);
      if (ownsRendererBootstrap(owner)) {
        queueMicrotask(() => sendFrameMetadata(owner));
      }
      return result;
    } as typeof original;
    history[method] = patched;
    owner.historyPatchRestorers.push(() => {
      if (history[method] === patched) {
        if (descriptor) {
          Object.defineProperty(history, method, descriptor);
        } else {
          delete history[method];
        }
      }
    });
  }

  const titleEl = document.querySelector("title");
  if (titleEl) {
    const observer = new MutationObserver(() => sendFrameMetadata(owner));
    observer.observe(titleEl, { subtree: true, characterData: true, childList: true });
    owner.observers.push(observer);
  }
}

function scheduleRendererTimer(
  owner: RendererBootstrapOwner,
  callback: () => void,
  delay: number,
): void {
  const timer = window.setTimeout(() => {
    owner.timers.delete(timer);
    if (!ownsRendererBootstrap(owner)) return;
    callback();
  }, delay);
  owner.timers.add(timer);
}

function teardownRenderer(owner: RendererBootstrapOwner): void {
  if (!owner.active) return;

  // Invalidate callbacks before releasing resources: queued microtasks or frames can still run.
  owner.active = false;
  if (activeRendererBootstrap?.owner === owner) {
    activeRendererBootstrap = null;
  }

  for (const timer of owner.timers) window.clearTimeout(timer);
  owner.timers.clear();

  for (const throttle of owner.frameThrottles) throttle.cancel();
  owner.frameThrottles.length = 0;

  for (const observer of owner.observers) observer.disconnect();
  owner.observers.length = 0;

  for (const removeListener of owner.listenerRemovers.splice(0)) removeListener();
  for (const disposeResource of owner.resourceDisposers.splice(0)) disposeResource();
  for (const restoreHistoryPatch of owner.historyPatchRestorers.splice(0)) restoreHistoryPatch();
  clearRendererIdentity();
}

export function bootstrapRenderer(resources: RendererBootstrapResources = {}): RendererBootstrapHandle | undefined {
  if (!isNudgeUiDev()) return;
  if (activeRendererBootstrap) return activeRendererBootstrap.handle;

  const owner: RendererBootstrapOwner = {
    active: true,
    listenerRemovers: [],
    resourceDisposers: [],
    observers: [],
    timers: new Set(),
    frameThrottles: [],
    historyPatchRestorers: [],
    ownRoots: [document.documentElement, document.head, document.body],
  };
  const handle: RendererBootstrapHandle = {
    teardown: () => teardownRenderer(owner),
  };
  activeRendererBootstrap = { owner, handle };

  try {
    observeFrameMetadata(owner);
    owner.resourceDisposers.push(() => disposeRuntimeIdentityClaims(document));
    if (getNudgeUiRuntimeConfig().capabilities.componentSemantics) {
      owner.resourceDisposers.push(startReactComponentRuntime());
    }
    owner.resourceDisposers.push(subscribeNudgeUiRuntime(() => sendFrameRuntime(owner)));
    const disposeDiagnostics = (resources.startProjectionDiagnostics ?? startRendererProjectionDiagnostics)();
    if (disposeDiagnostics) owner.resourceDisposers.push(disposeDiagnostics);
    const disposeSelector = (resources.installElementSelector ?? installRendererElementSelector)(
      (event) => isUserClick(event) && !isDocumentExploded(document),
    );
    if (disposeSelector) owner.resourceDisposers.push(disposeSelector);
    installRendererPanProxy(owner);

    let linkPreviewsEnabled = false;
    let previewedLink: HTMLAnchorElement | null = null;

    const sendLinkPreview = (anchor: HTMLAnchorElement | null, point: { x: number; y: number } | null): void => {
      if (!ownsRendererBootstrap(owner)) return;
      const identity = getRendererIdentity();
      if (!identity) return;
      const rect = anchor?.getBoundingClientRect() ?? null;
      const msg: LinkPreviewMessage = {
        type: "link-preview",
        protocolVersion: PROTOCOL_VERSION,
        url: anchor?.href ?? null,
        rect: rect
          ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
          : null,
        point,
        ...identity,
      };
      sendToParent(msg);
    };

    const reportLinkPreview = (anchor: HTMLAnchorElement | null, point: { x: number; y: number } | null): void => {
      if (anchor === previewedLink) return;
      previewedLink = anchor;
      sendLinkPreview(anchor, point);
    };

    const clearLinkPreview = (): void => {
      if (previewedLink) reportLinkPreview(null, null);
    };

    const onLinkMouseOver = (event: MouseEvent): void => {
      if (!linkPreviewsEnabled) return;
      const anchor = findClosestAnchor(event.target);
      reportLinkPreview(
        anchor && isLinkPreviewTarget(anchor) ? anchor : null,
        { x: event.clientX, y: event.clientY },
      );
    };

    const onLinkMouseOut = (event: MouseEvent): void => {
      if (!linkPreviewsEnabled || !previewedLink) return;
      const next = event.relatedTarget instanceof Element ? findClosestAnchor(event.relatedTarget) : null;
      if (next === previewedLink) return;
      reportLinkPreview(null, null);
    };

    window.addEventListener("mouseover", onLinkMouseOver, true);
    window.addEventListener("mouseout", onLinkMouseOut, true);
    document.addEventListener("scroll", clearLinkPreview, true);
    window.addEventListener("resize", clearLinkPreview);
    owner.listenerRemovers.push(
      () => window.removeEventListener("mouseover", onLinkMouseOver, true),
      () => window.removeEventListener("mouseout", onLinkMouseOut, true),
      () => document.removeEventListener("scroll", clearLinkPreview, true),
      () => window.removeEventListener("resize", clearLinkPreview),
    );

    const onClick = (event: MouseEvent): void => {
      if (!ownsRendererBootstrap(owner)) return;
      if ((window as Window & { [FLOW_REPLAYING_GLOBAL]?: boolean })[FLOW_REPLAYING_GLOBAL]) return;
      const anchor = findClosestAnchor(event.target);
      if (!anchor) return;
      if (!isEligibleNavigation(anchor, event)) return;
      if (!isLinkPreviewTarget(anchor)) return;

      const identity = getRendererIdentity();
      if (!identity) return;

      const msg: NavigationIntentMessage = {
        type: "navigation-intent",
        protocolVersion: PROTOCOL_VERSION,
        url: anchor.href,
        ...identity,
      };
      sendToParent(msg);
    };
    installRendererPageHold(owner);
    document.addEventListener("click", onClick, true);
    owner.listenerRemovers.push(() => document.removeEventListener("click", onClick, true));

    const onMessage = (event: MessageEvent): void => {
      if (!ownsRendererBootstrap(owner)) return;
      if (event.origin !== window.location.origin) return;
      if (event.source !== window.parent) return;
      const msg = event.data;

      if (msg && typeof msg === "object" && msg.type === "parent-ready") {
        if (typeof msg.protocolVersion !== "number" || msg.protocolVersion !== PROTOCOL_VERSION) return;
        const pr = msg as ParentReadyMessage;
        setRendererIdentity({
          projectId: pr.projectId,
          workspaceId: pr.workspaceId,
          cardId: pr.cardId,
        });
        sendFrameReady(owner);
        return;
      }

      const frameIdentity = getRendererIdentity();
      if (frameIdentity && isRendererMessageFor(msg, frameIdentity) && msg.type === "link-preview-state") {
        // SAFETY: the identity check proves a protocol message; the discriminator selects this shape.
        linkPreviewsEnabled = (msg as LinkPreviewStateMessage).enabled === true;
        if (!linkPreviewsEnabled) clearLinkPreview();
        return;
      }

      if (
        msg &&
        typeof msg === "object" &&
        msg.type === "replace-styles" &&
        getRendererIdentity()
      ) {
        const identity = getRendererIdentity()!;
        handleReplaceStyles(
          msg as Parameters<typeof handleReplaceStyles>[0],
          identity.projectId,
          identity.workspaceId,
          identity.cardId,
        );
      }
    };
    window.addEventListener("message", onMessage);
    owner.listenerRemovers.push(() => window.removeEventListener("message", onMessage));

    // The controller's listener may attach after the renderer boots; retry briefly, and every path is idempotent.
    let helloAttempts = 0;
    const solicitHandshake = (): void => {
      if (!ownsRendererBootstrap(owner) || getRendererIdentity() || helloAttempts >= 5) return;
      helloAttempts += 1;
      const hello: RendererHelloMessage = {
        type: "renderer-hello",
        protocolVersion: PROTOCOL_VERSION,
      };
      sendToParent(hello);
      scheduleRendererTimer(owner, solicitHandshake, 400 * helloAttempts);
    };
    solicitHandshake();
  } catch (error) {
    teardownRenderer(owner);
    throw error;
  }

  return handle;
}

function installRendererPageHold(owner: RendererBootstrapOwner): void {
  const hold = installPageHold({ panel: isPageSurface() ? document.getElementById(NUDGE_UI_MOUNT_ID) : null });
  owner.resourceDisposers.push(() => hold.dispose());
  const onMessage = (event: MessageEvent): void => {
    if (!ownsRendererBootstrap(owner)) return;
    if (event.origin !== window.location.origin || event.source !== window.parent) return;
    const identity = getRendererIdentity();
    if (!identity || !isRendererMessageFor(event.data, identity)) return;
    if ((event.data as PageHoldStateMessage).type === "page-hold-state") hold.setMode((event.data as PageHoldStateMessage).mode);
  };
  window.addEventListener("message", onMessage);
  owner.listenerRemovers.push(() => window.removeEventListener("message", onMessage));
}

function installRendererPanProxy(owner: RendererBootstrapOwner): void {
  let spaceHeld = false;
  let panning = false;
  let boardGesturesEnabled = false;
  let boardScrollPans = false;
  let boardZooms = false;
  let spacePans = false;
  let nativeAppInteraction = false;

  const panMoveUpdate = createFrameThrottle((point: { x: number; y: number }) => {
    if (!ownsRendererBootstrap(owner)) return;
    const identity = getRendererIdentity();
    if (!identity) return;
    const message: PanMoveMessage = {
      type: "pan-move",
      protocolVersion: PROTOCOL_VERSION,
      point,
      ...identity,
    };
    sendToParent(message);
  });
  owner.frameThrottles.push(panMoveUpdate);

  function isEditableTarget(target: EventTarget | null): boolean {
    return target instanceof HTMLElement
      && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
  }

  function sendSpaceState(): void {
    if (!ownsRendererBootstrap(owner)) return;
    const identity = getRendererIdentity();
    if (!identity) return;
    const message: PanModifierMessage = {
      type: "pan-modifier",
      protocolVersion: PROTOCOL_VERSION,
      spaceHeld,
      ...identity,
    };
    sendToParent(message);
  }

  function reportExploded(exploded: boolean): void {
    const identity = getRendererIdentity();
    if (!identity) return;
    const message: DebugViewPhaseMessage = {
      type: "debug-view-phase",
      protocolVersion: PROTOCOL_VERSION,
      exploded,
      ...identity,
    };
    sendToParent(message);
  }

  const debugView = createRendererDebugView(document, selectRendererElement, reportExploded);
  owner.listenerRemovers.push(() => debugView.dispose());
  const animationSpeed = createPageAnimationSpeed(document);
  owner.listenerRemovers.push(() => animationSpeed.dispose());

  const onMessage = (event: MessageEvent): void => {
    if (!ownsRendererBootstrap(owner)) return;
    if (event.origin !== window.location.origin || event.source !== window.parent) return;
    const identity = getRendererIdentity();
    if (!identity || !isRendererMessageFor(event.data, identity)) return;
    if ((event.data as DebugViewStateMessage).type === "debug-view-state") {
      const state = (event.data as DebugViewStateMessage).state;
      if (isDebugViewState(state)) {
        debugView.apply(state);
        animationSpeed.apply(state.animationSpeed);
      }
      return;
    }
    if ((event.data as PageRestStateMessage).type === "page-rest-state") {
      animationSpeed.rest((event.data as PageRestStateMessage).resting === true);
      return;
    }
    if ((event.data as AnimationReplayMessage).type === "animation-replay") {
      replayPageAnimations(document);
      return;
    }
    if ((event.data as PanModifierMessage).type === "pan-modifier") {
      spaceHeld = (event.data as PanModifierMessage).spaceHeld;
    }
    if ((event.data as BoardGestureStateMessage).type === "board-gesture-state") {
      boardGesturesEnabled = (event.data as BoardGestureStateMessage).enabled;
      boardScrollPans = (event.data as BoardGestureStateMessage).panScroll === true;
      boardZooms = (event.data as BoardGestureStateMessage).zoom ?? boardGesturesEnabled;
      nativeAppInteraction = (event.data as BoardGestureStateMessage).panScroll === false;
      spacePans = boardGesturesEnabled
        && ((event.data as BoardGestureStateMessage).spacePan ?? !nativeAppInteraction);
      if (!boardGesturesEnabled || !spacePans) {
        spaceHeld = false;
        endPan();
      }
    }
  };
  window.addEventListener("message", onMessage);
  owner.listenerRemovers.push(() => window.removeEventListener("message", onMessage));

  function sendAppInteractionModifier(held: boolean): void {
    const identity = getRendererIdentity();
    if (!identity) return;
    sendToParent({ type: "app-interaction-modifier", protocolVersion: PROTOCOL_VERSION, held, ...identity });
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!ownsRendererBootstrap(owner) || isInspectorUiEvent(event)) return;
    // Shift+A adds flex, so only A on its own lets the app take the pointer.
    if (event.code === APP_INTERACTION_KEY && !event.shiftKey && !event.repeat && !isEditableTarget(event.target)) sendAppInteractionModifier(true);
    const zoomStep = canvasZoomStepForEvent(event);
    const identity = zoomStep === null ? null : getRendererIdentity();
    if (zoomStep !== null && identity) {
      event.preventDefault();
      const message: ZoomStepMessage = { type: "zoom-step", protocolVersion: PROTOCOL_VERSION, direction: zoomStep, ...identity };
      sendToParent(message);
    }
    if (spacePans && event.code === "Space" && !event.repeat && !isEditableTarget(event.target)) {
      spaceHeld = true;
      if (getRendererIdentity()) event.preventDefault();
      sendSpaceState();
    }
  };
  window.addEventListener("keydown", onKeyDown, true);
  owner.listenerRemovers.push(() => window.removeEventListener("keydown", onKeyDown, true));

  const onKeyUp = (event: KeyboardEvent): void => {
    if (!ownsRendererBootstrap(owner)) return;
    if (event.code === APP_INTERACTION_KEY) sendAppInteractionModifier(false);
    if (event.code === "Space") {
      spaceHeld = false;
      sendSpaceState();
    }
  };
  window.addEventListener("keyup", onKeyUp, true);
  owner.listenerRemovers.push(() => window.removeEventListener("keyup", onKeyUp, true));

  function endPan(): void {
    if (!ownsRendererBootstrap(owner)) {
      panMoveUpdate.cancel();
      panning = false;
      return;
    }
    if (!panning) {
      panMoveUpdate.cancel();
      return;
    }
    // Pointer-up can arrive before the next frame; flush the latest point so the final position is not lost.
    panMoveUpdate.flush();
    panning = false;
    const identity = getRendererIdentity();
    if (!identity) return;
    const message: PanEndMessage = {
      type: "pan-end",
      protocolVersion: PROTOCOL_VERSION,
      ...identity,
    };
    sendToParent(message);
  }

  const onPointerDown = (event: PointerEvent): void => {
    if (!ownsRendererBootstrap(owner)) return;
    // Replayed pointer events bypass board pan even while Space is held, so flow steps reach their target.
    if ((window as { __nudgeUiFlowReplaying?: boolean }).__nudgeUiFlowReplaying === true) return;
    if (!spacePans || !spaceHeld || event.button !== 0 || isEditableTarget(event.target)) return;
    const identity = getRendererIdentity();
    if (!identity) return;
    panning = true;
    event.preventDefault();
    const target = event.target;
    if (target instanceof HTMLElement) {
      // A synthetic pointerdown has no active pointer to capture, so the browser throws. Panning still starts; only the capture is skipped.
      try {
        target.setPointerCapture?.(event.pointerId);
      } catch {
      }
    }
    const message: PanStartMessage = {
      type: "pan-start",
      protocolVersion: PROTOCOL_VERSION,
      point: { x: event.clientX, y: event.clientY },
      ...identity,
    };
    sendToParent(message);
  };
  document.addEventListener("pointerdown", onPointerDown, true);
  owner.listenerRemovers.push(() => document.removeEventListener("pointerdown", onPointerDown, true));

  const onPointerMove = (event: PointerEvent): void => {
    if (!ownsRendererBootstrap(owner)) return;
    if (!panning) return;
    event.preventDefault();
    panMoveUpdate.schedule({ x: event.clientX, y: event.clientY });
  };
  document.addEventListener("pointermove", onPointerMove, true);
  owner.listenerRemovers.push(() => document.removeEventListener("pointermove", onPointerMove, true));

  document.addEventListener("pointerup", endPan, true);
  owner.listenerRemovers.push(() => document.removeEventListener("pointerup", endPan, true));
  document.addEventListener("pointercancel", endPan, true);
  owner.listenerRemovers.push(() => document.removeEventListener("pointercancel", endPan, true));

  const onBlur = (event: FocusEvent): void => {
    if (event.target !== window || !ownsRendererBootstrap(owner)) return;
    if (!window.parent.document.hasFocus()) sendAppInteractionModifier(false);
    spaceHeld = false;
    sendSpaceState();
    endPan();
  };
  window.addEventListener("blur", onBlur, true);
  owner.listenerRemovers.push(() => window.removeEventListener("blur", onBlur, true));

  const onWheel = (event: WheelEvent): void => {
    if (!ownsRendererBootstrap(owner)) return;
    const zoom = event.ctrlKey || event.metaKey;
    if (zoom ? !boardZooms : !boardGesturesEnabled || !boardScrollPans) return;
    const identity = getRendererIdentity();
    if (!identity) return;
    event.preventDefault();
    event.stopPropagation();
    if (!zoom) {
      const delta = wheelPanDelta(event, { width: window.innerWidth, height: window.innerHeight });
      const message: WheelPanMessage = {
        type: "wheel-pan", protocolVersion: PROTOCOL_VERSION,
        deltaX: delta.x, deltaY: delta.y, ...identity,
      };
      sendToParent(message);
      return;
    }
    const message: ZoomMessage = {
      type: "zoom",
      protocolVersion: PROTOCOL_VERSION,
      deltaY: event.deltaY,
      point: { x: event.clientX, y: event.clientY },
      ...identity,
    };
    sendToParent(message);
  };
  const wheelOptions = { capture: true, passive: false };
  window.addEventListener("wheel", onWheel, wheelOptions);
  owner.listenerRemovers.push(() => window.removeEventListener("wheel", onWheel, wheelOptions));
}
