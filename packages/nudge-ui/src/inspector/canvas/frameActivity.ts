import { useSyncExternalStore } from "react";
import { getComments, subscribeComments } from "../comments/store.ts";
import { pageRoute } from "../drafts/model.ts";
import { flowFrameSource, getFlowsSnapshot, statusKey, subscribeFlows } from "../flows/flowsStore.ts";
import { getPagesToCheck, subscribeClipboardHandoff } from "../prompt/clipboardHandoff.ts";
import {
  getCanvasCards,
  getFocusedCardId,
  getActivePage,
  getPageViews,
  getSelectedCardId,
  getVisibleBoardViewport,
  isFileMissing,
  subscribeCanvasCards,
  type CanvasCard,
} from "./canvasStore.ts";
import { cardPage, MAIN_PAGE } from "./canvasPages.ts";
import { contentSourceUrl, flowStateOf } from "./frameContent.ts";
import { cardScreenDistance } from "./layout.ts";
import { takePagePicture, type PagePicture } from "./pagePictures.ts";
import { findCanvasCardIdByDocument, getRegisteredFrames, subscribeFrameRegistry } from "./projection.ts";
import { getBoardCamera, getCanvasPresentation, isAppInUse, subscribeCanvasView, type CanvasCamera } from "./viewStore.ts";

/**
 * All pages share the editor's thread and memory, so a page loads once its card comes near the view, stands still while
 * it is out of view, and is put away when it stays there and there are many.
 *
 * `away`: no page, and nowhere near the view. `waiting`: near the view, and next to load. `running`: loading or loaded.
 * `paused`: loaded, but Chrome neither draws it nor gives it animation frames. Its timers go on.
 */
export type FrameActivity = "away" | "waiting" | "running" | "paused";

interface Frame {
  activity: FrameActivity;
  inView: boolean;
  near: boolean;
  /** When the card was last known to be in view. */
  seenAt: number;
  /** When its page began to load. */
  startedAt: number;
  /** Until when its page runs, seen or not. */
  runsUntil: number;
  /** What its page looked like when it was put away. */
  picture: PagePicture | null;
}

/** In screen pixels, so that a page runs again just before it shows. */
const VIEW_MARGIN_PX = 100;
/** Longer than the camera and the frames take to glide to a new place. */
const PAUSE_AFTER_MS = 1_000;
/** For a page that has only just answered to draw itself, and for one that is woken to come to rest. */
const SETTLE_MS = 3_000;
/** Loading a page holds up a pan, and a pan passes many frames that nobody wants to look at. */
const CAMERA_REST_MS = 200;
const LOADS_AT_ONCE = 2;
/** A page that takes longer than this no longer keeps the next one waiting. */
const LOAD_TURN_MS = 10_000;
/** With more loaded pages than this, those that were not seen for a while go. */
const KEPT_PAGES = 8;
const PUT_AWAY_AFTER_MS = 60_000;

const frames = new Map<string, Frame>();
const usedPages = new WeakSet<Document>();
const listeners = new Set<() => void>();
let lastCamera: CanvasCamera | null = null;
let cameraMovedAt = -Infinity;
let puttingAway = false;
let timer: number | undefined;

function activeCardId(cards: readonly CanvasCard[]): string | undefined {
  return getSelectedCardId() ?? getFocusedCardId() ?? cards[0]?.id;
}

/** How far each card is from being looked at. A page that is needed out of view counts as near. */
function cardDistances(cards: readonly CanvasCard[], reach: number): Map<string, number> {
  const active = activeCardId(cards);
  const camera = getBoardCamera();
  const viewport = getVisibleBoardViewport();
  const onBoard = getCanvasPresentation() === "canvas";
  const page = getActivePage();
  const distances = new Map(cards.map((card) => [
    card.id,
    card.id === active ? 0 : onBoard && cardPage(card) === page ? cardScreenDistance(card, camera, viewport) : Infinity,
  ]));
  const needOneOf = (pages: readonly CanvasCard[]): void => {
    const page = pages.find((card) => isLoaded(frames.get(card.id))) ?? pages[0];
    if (page) distances.set(page.id, Math.min(reach, distances.get(page.id)!));
  };
  const pages = cards.filter((card) => card.content.kind === "route");
  // A component sheet copies the theme of the app.
  if (cards.some((card) => card.content.kind === "component" && distances.get(card.id)! <= reach)) needOneOf(pages);
  // What an agent was sent stays in the list until its page shows that it is done.
  for (const route of routesToCheck()) {
    needOneOf(pages.filter(({ content }) => !flowStateOf(content) && pageRoute(contentSourceUrl(content)) === route));
  }
  return distances;
}

function routesToCheck(): Set<string> {
  return new Set([
    ...getPagesToCheck(),
    ...getComments().filter((comment) => comment.handedOff).map((comment) => pageRoute(comment.route)),
  ]);
}

function isLoaded(frame: Frame | undefined): boolean {
  return frame?.activity === "running" || frame?.activity === "paused";
}

/** A flow state that has not been captured yet has no page to load, and neither has a card whose file is gone. */
function hasPage(card: CanvasCard): boolean {
  if (isFileMissing(card)) return false;
  const flow = flowStateOf(card.content);
  return !flow || flowFrameSource(getFlowsSnapshot(), card.id, flow).mode !== "pending";
}

/** Its steps can wait for an animation, which a paused page does not run. */
function isReplaying(card: CanvasCard): boolean {
  const flow = flowStateOf(card.content);
  return !!flow && getFlowsSnapshot().replaying.has(statusKey(flow.flowId, flow.stateId));
}

/** Brings every card up to date, and returns whether any of them changed. */
function update(): boolean {
  const now = Date.now();
  const cards = getCanvasCards();
  const registered = getRegisteredFrames();
  let changed = false;
  let wakeAt = Infinity;
  const isDue = (time: number): boolean => {
    if (time > now) wakeAt = Math.min(wakeAt, time);
    return time <= now;
  };
  const become = (frame: Frame, activity: FrameActivity): void => {
    changed ||= frame.activity !== activity;
    frame.activity = activity;
  };

  const camera = getBoardCamera();
  if (lastCamera && camera !== lastCamera) cameraMovedAt = now;
  lastCamera = camera;

  for (const id of frames.keys()) {
    if (!cards.some((card) => card.id === id)) frames.delete(id);
  }

  const { width, height } = getVisibleBoardViewport();
  const reach = Math.max(width, height) / 2;
  const distances = cardDistances(cards, reach);
  const active = activeCardId(cards);
  const waiting: CanvasCard[] = [];
  let loading = 0;
  const load = (card: CanvasCard, startedAt: number): void => {
    if (isDue(startedAt + LOAD_TURN_MS)) return;
    // The page that is worked on does not share its turn.
    loading += card.id === active ? LOADS_AT_ONCE : 1;
  };
  for (const card of cards) {
    const distance = distances.get(card.id)!;
    const inView = distance <= VIEW_MARGIN_PX;
    let frame = frames.get(card.id);
    if (!frame) frames.set(card.id, frame = { activity: "away", inView, near: false, seenAt: now, startedAt: now, runsUntil: Infinity, picture: null });
    // One that has just left was in view until now, however long ago the last change was.
    if (inView || frame.inView) frame.seenAt = now;
    frame.inView = inView;
    frame.near = distance <= reach;
    const loads = hasPage(card);
    if (!loads || !isLoaded(frame)) {
      become(frame, frame.near ? "waiting" : "away");
      if (loads && frame.near) waiting.push(card);
      continue;
    }
    if (!registered.has(card.id)) {
      frame.runsUntil = Infinity;
      load(card, frame.startedAt);
    } else if (frame.runsUntil === Infinity) {
      frame.runsUntil = now + SETTLE_MS;
    }
    const rests = !inView && !isReplaying(card) && isDue(Math.max(frame.seenAt + PAUSE_AFTER_MS, frame.runsUntil));
    become(frame, rests ? "paused" : "running");
  }

  waiting.sort((left, right) => Number(right.id === active) - Number(left.id === active)
    || distances.get(left.id)! - distances.get(right.id)!);
  for (const card of waiting) {
    if (card.id !== active && (loading >= LOADS_AT_ONCE || !isDue(cameraMovedAt + CAMERA_REST_MS))) break;
    const frame = frames.get(card.id)!;
    frame.startedAt = now;
    frame.seenAt = now;
    become(frame, "running");
    load(card, now);
  }

  const loaded = cards.filter((card) => isLoaded(frames.get(card.id)));
  if (listeners.size > 0 && !puttingAway && loaded.length > KEPT_PAGES) {
    const [oldest] = loaded.filter(({ id }) => canPutAway(id)).sort((left, right) => frames.get(left.id)!.seenAt - frames.get(right.id)!.seenAt);
    if (oldest && isDue(frames.get(oldest.id)!.seenAt + PUT_AWAY_AFTER_MS) && isDue(cameraMovedAt + CAMERA_REST_MS)) void putAway(oldest.id);
  }

  window.clearTimeout(timer);
  if (listeners.size > 0 && wakeAt < Infinity) timer = window.setTimeout(refreshFrameActivity, wakeAt - now);
  return changed;
}

/** For what the stores do not tell, such as the board changing size. */
export function refreshFrameActivity(): void {
  if (listeners.size > 0 && update()) notify();
}

function notify(): void {
  listeners.forEach((listener) => listener());
}

function canPutAway(cardId: string): boolean {
  const frame = frames.get(cardId);
  const page = getRegisteredFrames().get(cardId)?.contentDocument;
  // The app is what every other page comes back to.
  if (getActivePage() !== MAIN_PAGE && getPageViews().get(MAIN_PAGE)?.cardId === cardId) return false;
  return frame?.activity === "paused" && !frame.near && !!page && !usedPages.has(page);
}

/** Taking a picture holds up the editor for a moment. */
function untilIdle(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(() => resolve(), { timeout: 2_000 });
    else window.setTimeout(resolve, 0);
  });
}

async function putAway(cardId: string): Promise<void> {
  puttingAway = true;
  const iframe = getRegisteredFrames().get(cardId)!;
  const page = iframe.contentDocument;
  await untilIdle();
  const picture = await takePagePicture(iframe).catch(() => null);
  puttingAway = false;
  const frame = frames.get(cardId);
  // Somebody may have come back to it by now.
  if (frame && canPutAway(cardId) && iframe.contentDocument === page) {
    frame.activity = "away";
    frame.picture = picture;
    notify();
  }
  refreshFrameActivity();
}

let unwatch: (() => void) | null = null;

export function subscribeFrameActivity(listener: () => void): () => void {
  listeners.add(listener);
  if (!unwatch) {
    const stops = [subscribeCanvasCards, subscribeCanvasView, subscribeFrameRegistry, subscribeFlows, subscribeClipboardHandoff, subscribeComments]
      .map((subscribe) => subscribe(refreshFrameActivity));
    unwatch = () => stops.forEach((stop) => stop());
    refreshFrameActivity();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    unwatch?.();
    unwatch = null;
    window.clearTimeout(timer);
    frames.clear();
    lastCamera = null;
    cameraMovedAt = -Infinity;
  };
}

/** A card that is not on the canvas, such as the one page of the extension, always runs. */
export function getFrameActivity(cardId: string): FrameActivity {
  // The first cards render before anything subscribes.
  if (!frames.has(cardId)) update();
  return frames.get(cardId)?.activity ?? "running";
}

export function useFrameActivity(cardId: string): FrameActivity {
  return useSyncExternalStore(subscribeFrameActivity, () => getFrameActivity(cardId), () => getFrameActivity(cardId));
}

/** What stands in for a page that was put away, once its card is near the view again. */
export function usePagePicture(cardId: string): PagePicture | null {
  const read = (): PagePicture | null => getFrameActivity(cardId) === "away" ? null : frames.get(cardId)?.picture ?? null;
  return useSyncExternalStore(subscribeFrameActivity, read, read);
}

export function dropPagePicture(cardId: string): void {
  const frame = frames.get(cardId);
  if (!frame?.picture) return;
  frame.picture = null;
  notify();
}

/** What somebody typed or opened in a page is lost when it loads again, so a page that was used is never put away. */
export function watchPageUse(page: Document): () => void {
  const use = (event: Event): void => { if (event.isTrusted && isAppInUse()) usedPages.add(page); };
  page.addEventListener("pointerdown", use, true);
  page.addEventListener("keydown", use, true);
  return () => {
    page.removeEventListener("pointerdown", use, true);
    page.removeEventListener("keydown", use, true);
  };
}

function pausedFrame(page: Document): Frame | null {
  const cardId = findCanvasCardIdByDocument(page);
  const frame = cardId === null ? undefined : frames.get(cardId);
  return frame?.activity === "paused" ? frame : null;
}

/** Transitions in a paused page stay at their first step, so its computed styles are still the old ones. */
export function isPagePaused(page: Document): boolean {
  return pausedFrame(page) !== null;
}

/** Lets a paused page run for a few seconds, so that it can be checked. Returns whether it was paused. */
export function wakePage(page: Document): boolean {
  const frame = pausedFrame(page);
  if (!frame) return false;
  frame.runsUntil = Date.now() + SETTLE_MS;
  refreshFrameActivity();
  return true;
}
