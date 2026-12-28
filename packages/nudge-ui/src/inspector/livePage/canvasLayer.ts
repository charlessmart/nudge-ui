import { createNudgeUiEditorUrl, openNudgeUi } from "../../transport/editor.ts";
import { subscribeCanvasCards } from "../canvas/canvasStore.ts";
import { flushAutoSave } from "../canvas/sessionStore.ts";
import { getSelectedElements } from "../selection/selectionStore.ts";
import { sessionTimeline } from "../workspace/timeline.ts";
import { dismissToast, showToast } from "../ui/Toast.tsx";
import type { CanvasEditor, CanvasEditorFrame } from "./canvasEditor.ts";
import type { CanvasRequest } from "./livePage.ts";
import { copyScroll, findInCopy } from "./pageState.ts";

const LAYER_ID = "nudge-ui-canvas-layer";
/** The first moments with Nudge are for the live page. */
const PREPARE_AFTER_MS = 1_200;
const FOLLOW_PAGE_AFTER_MS = 600;
/** For the copy to finish what it does after loading, before it stands still until it is needed. */
const REST_AFTER_MS = 3_000;
const POLL_MS = 40;
/** A page that is still fetching looks different from the live one for a while. */
const SAME_SIZE = 0.9;
const QUIET_MS = 700;
/** Longer than a large app takes to start again; after it the editor opens the way it always did, by loading. */
const GIVE_UP_AFTER_MS = 60_000;
const NOTICE_AFTER_MS = 200;

export interface CanvasLayerOptions {
  /** Takes Nudge off the live page, which gives up the workspace. */
  readonly leavePage: () => void;
  readonly onClose: (url: string) => void;
}

export interface CanvasLayer {
  open(request: CanvasRequest): void;
  dispose(): void;
}

function pageSize(): { width: number; height: number } {
  return { width: document.documentElement.clientWidth, height: window.innerHeight };
}

/** Not `history.replaceState`, which routers replace to hear of navigation. */
function replaceAddress(url: string): void {
  if (window.location.href !== url) History.prototype.replaceState.call(window.history, window.history.state, "", url);
}

function merge(waiting: CanvasRequest | null, next: CanvasRequest): CanvasRequest {
  if (waiting?.kind === "wheel" && next.kind === "wheel") return { ...next, deltaY: waiting.deltaY + next.deltaY };
  return waiting && next.kind === "wheel" ? waiting : next;
}

/** A whole editor in a frame above the live page. It loads out of sight, so that the canvas is there when it is asked for. */
export function createCanvasLayer({ leavePage, onClose }: CanvasLayerOptions): CanvasLayer {
  let frame: CanvasEditorFrame | null = null;
  let layer: HTMLDivElement | null = null;
  let editor: CanvasEditor | null = null;
  let waiting: CanvasRequest | null = null;
  let isOpen = false;
  let disposed = false;
  let copySize = { count: 0, since: 0 };
  let followTimer: number | undefined;
  let restTimer: number | undefined;
  /** Where the live page is while the address bar follows the canvas. */
  let liveUrl = window.location.href;
  let followed = window.location.href;

  function prepare(): void {
    if (frame || disposed) return;
    flushAutoSave();
    layer = document.createElement("div");
    layer.id = LAYER_ID;
    layer.inert = true;
    layer.setAttribute("data-nudge-ui", "canvas-layer");
    layer.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;margin:0;border:0;padding:0;opacity:0;pointer-events:none;z-index:2147483647;background:transparent";
    frame = document.createElement("iframe");
    frame.title = "Nudge canvas";
    frame.style.cssText = "display:block;width:100%;height:100%;border:0;margin:0;color-scheme:normal";
    frame.nudgeUiHost = {
      provide(next) {
        editor = next;
        next.cover(pageSize());
        void whenReady().then(rest);
      },
      address(url) {
        if (isOpen) replaceAddress(createNudgeUiEditorUrl(url));
      },
      close(url) {
        onClose(url);
      },
    };
    frame.src = createNudgeUiEditorUrl(window.location.href);
    layer.append(frame);
    // Outside the body, which apps empty and Nudge lists.
    document.documentElement.append(layer);
  }

  /** The copy shows what the live page shows, or has come to rest without it. */
  function copyIsReady(): boolean {
    const page = editor?.page();
    if (!page || page.readyState !== "complete") return false;
    const count = page.querySelectorAll("body *").length;
    if (count !== copySize.count) copySize = { count, since: performance.now() };
    if (count === 0) return false;
    return count >= document.querySelectorAll("body *").length * SAME_SIZE || performance.now() - copySize.since > QUIET_MS;
  }

  async function whenReady(): Promise<boolean> {
    const until = performance.now() + GIVE_UP_AFTER_MS;
    while (!copyIsReady()) {
      if (disposed || performance.now() > until) return false;
      await new Promise((resolve) => window.setTimeout(resolve, POLL_MS));
    }
    return !disposed;
  }

  /** Chrome then neither draws the copy nor gives it animation frames. */
  function rest(): void {
    window.clearTimeout(restTimer);
    restTimer = window.setTimeout(() => {
      if (layer && !isOpen && !waiting) layer.style.contentVisibility = "hidden";
    }, REST_AFTER_MS);
  }

  function wake(): void {
    window.clearTimeout(restTimer);
    if (layer) layer.style.contentVisibility = "";
  }

  async function handOver(): Promise<void> {
    const notice = window.setTimeout(() => {
      noticeId = showToast({ tone: "info", title: "Opening the canvas…", timeout: GIVE_UP_AFTER_MS });
    }, NOTICE_AFTER_MS);
    let noticeId: string | null = null;
    prepare();
    wake();
    let ready = await whenReady();
    if (ready) {
      flushAutoSave();
      editor?.sync();
      if (waiting?.kind !== "show") editor?.cover(pageSize());
      ready = await whenReady();
    }
    window.clearTimeout(notice);
    if (noticeId) dismissToast(noticeId);
    if (disposed) return;
    const copy = editor?.page();
    if (!ready || !editor || !layer || !frame || !copy || !waiting) {
      flushAutoSave();
      openNudgeUi({ rememberTab: true });
      return;
    }
    const request = waiting;
    const samePage = copy.location.pathname === window.location.pathname;
    const selected = samePage
      ? getSelectedElements().flatMap(({ domElement }) => findInCopy(domElement, copy) ?? []) as HTMLElement[]
      : [];
    if (samePage) copyScroll(document, copy);
    // All of this is one task, so the screen goes from the one to the other.
    waiting = null;
    isOpen = true;
    liveUrl = window.location.href;
    const history = sessionTimeline.editHistory();
    leavePage();
    editor.open(history);
    editor.select(selected);
    layer.inert = false;
    layer.style.opacity = "1";
    layer.style.pointerEvents = "auto";
    document.documentElement.style.setProperty("overflow", "hidden");
    replaceAddress(createNudgeUiEditorUrl(copy.location.href));
    window.addEventListener("focusin", keepFromPage, true);
    window.addEventListener("focusout", keepFromPage, true);
    window.addEventListener("wheel", forwardWheel, { capture: true, passive: false });
    frame.contentWindow?.focus();
    editor.request(request);
  }

  /** A dialog that keeps the focus inside itself would take it back from the canvas. */
  function keepFromPage(event: Event): void {
    event.stopImmediatePropagation();
  }

  /** The rest of a pinch goes to the page it began on. */
  function forwardWheel(event: WheelEvent): void {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    editor?.request({ kind: "wheel", point: { x: event.clientX, y: event.clientY }, deltaY: event.deltaY });
  }

  /** The live page went somewhere else without loading. */
  function followPage(): void {
    if (isOpen || window.location.href === followed) return;
    followed = window.location.href;
    window.clearTimeout(followTimer);
    followTimer = window.setTimeout(() => {
      if (isOpen || waiting || !editor) return;
      wake();
      flushAutoSave();
      editor.sync();
      editor.cover(pageSize());
      void whenReady().then(rest);
    }, FOLLOW_PAGE_AFTER_MS);
  }

  const stopFollowing = subscribeCanvasCards(followPage);
  const prepareTimer = window.setTimeout(() => {
    if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(prepare, { timeout: 2_000 });
    else prepare();
  }, PREPARE_AFTER_MS);

  return {
    open(request) {
      if (disposed) return;
      if (isOpen) {
        editor?.request(request);
        return;
      }
      const first = waiting === null;
      waiting = merge(waiting, request);
      if (first) void handOver();
    },
    dispose() {
      disposed = true;
      stopFollowing();
      window.clearTimeout(prepareTimer);
      window.clearTimeout(followTimer);
      window.clearTimeout(restTimer);
      if (isOpen) {
        window.removeEventListener("focusin", keepFromPage, true);
        window.removeEventListener("focusout", keepFromPage, true);
        window.removeEventListener("wheel", forwardWheel, true);
        editor?.release();
        document.documentElement.style.removeProperty("overflow");
        replaceAddress(liveUrl);
      }
      layer?.remove();
      layer = null;
      frame = null;
      editor = null;
      isOpen = false;
    },
  };
}
