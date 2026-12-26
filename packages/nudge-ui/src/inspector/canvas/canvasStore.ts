import type { FrameContent } from "./frameContent.ts";
import { artifactSourceUrl, type HtmlArtifactMetadata } from "../../transport/artifacts.ts";
import { iterationId, contentSourceUrl, flowRouteUrl, flowStateOf, type FlowStateBinding } from "./frameContent.ts";
import type { FlowDefinition, FlowState } from "../../transport/flows.ts";
import { FLOW_DEFAULT_VIEWPORT, FLOW_FRAME_GAP, FLOW_ROW_GAP, flowGrid } from "../flows/flowLayout.ts";
import { canRemoveCard, cardPage, COMPONENTS_PAGE, designPage, flowPage, isDesignPage, isFlowPage, MAIN_PAGE, type PageId } from "./canvasPages.ts";
import { frameLifecycle } from "./frameLifecycle.ts";
import { recordCanvasChange, discardCanvasHistory } from "../workspace/timeline.ts";
import { useSyncExternalStore } from "react";
import {
  DEFAULT_CAMERA,
  getBoardCamera,
  getCanvasPresentation,
  placeBoardCamera,
  restoreCanvasView,
  setCanvasPresentation,
  type CanvasCamera,
  type CanvasPresentation,
} from "./viewStore.ts";
import { normalizeUrl, normalizedUrlKey, type NormalizedUrl } from "./normalizeUrl.ts";
import {
  applyLayoutShifts,
  boundsOf,
  centerCamera,
  fitCamera,
  layoutShifts,
  nextCardPosition,
  pushOverlappingCards,
  reinsertInRecordedOrder,
  iterationPosition,
  type Bounds,
} from "./layout.ts";

export interface FrameGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CanvasCard extends FrameGeometry {
  id: string;
  content: FrameContent;
  entrance?: "linked" | "iteration";
  animateEntrance?: boolean;
  title: string | null;
  /** See `cardPage`. */
  page?: PageId;
}

export const CARD_GAP = 40;
export const FIT_ALL_PADDING = 80;
export const PRIMARY_CARD_INSET = 40;

function defaultViewportSize() {
  return {
    width: window.innerWidth || 1024,
    height: window.innerHeight || 768,
  };
}

let cards: CanvasCard[] = [];
let focusedCardId: string | null = null;
let selectedCardId: string | null = null;
/** The page of the focused card. Only `moveTo` and hydration change it. */
let activePage: PageId = MAIN_PAGE;
let cardIdCounter = 0;
let lastUsedCardSize: { width: number; height: number } | null = null;
const listeners = new Set<() => void>();

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function subscribeCanvasCards(cb: () => void): () => void {
  return subscribe(cb);
}

function getCards(): CanvasCard[] {
  return cards;
}

let notificationDepth = 0;
let notificationPending = false;

export function batchCanvasChanges<T>(operation: () => T): T {
  notificationDepth += 1;
  try { return operation(); } finally {
    notificationDepth -= 1;
    if (notificationDepth === 0 && notificationPending) { notificationPending = false; notify(); }
  }
}

function notify(): void {
  if (notificationDepth > 0) { notificationPending = true; return; }
  listeners.forEach((l) => l());
}

/** How a page was left, so that going back to it feels like it never went away. */
export interface PageView {
  readonly camera: CanvasCamera;
  readonly presentation: CanvasPresentation;
  readonly cardId: string | null;
}

let pageViews = new Map<PageId, PageView>();

export function getActivePage(): PageId {
  return activePage;
}

export function useActivePage(): PageId {
  return useSyncExternalStore(subscribe, getActivePage, getActivePage);
}

export function getPageCards(page: PageId = activePage, from: readonly CanvasCard[] = cards): CanvasCard[] {
  return from.filter((card) => cardPage(card) === page);
}

export function isOnOpenPage(cardId: string): boolean {
  return getPageCards().some((card) => card.id === cardId);
}

/** The views of the other pages; the open one is the canvas view itself. */
export function getPageViews(): ReadonlyMap<PageId, PageView> {
  return pageViews;
}

/** Selects a card, and opens the page it is on. */
function moveTo(cardId: string | null): void {
  const left = focusedCardId;
  focusedCardId = cardId;
  selectedCardId = cardId;
  const card = cards.find((candidate) => candidate.id === cardId);
  const page = card ? cardPage(card) : MAIN_PAGE;
  if (page === activePage) return;
  if (getPageCards().length > 0) pageViews.set(activePage, { camera: getBoardCamera(), presentation: getCanvasPresentation(), cardId: left });
  else pageViews.delete(activePage);
  activePage = page;
  const view = pageViews.get(page);
  if (view) {
    restoreCanvasView(view);
    return;
  }
  const viewport = visibleViewport();
  const bounds = boundsOf(getPageCards());
  restoreCanvasView({
    presentation: page === MAIN_PAGE ? "focus" : "canvas",
    camera: (isFlowPage(page) ? fitFlowCamera(bounds, viewport) : fitCamera(bounds, viewport, FIT_ALL_PADDING)) ?? DEFAULT_CAMERA,
  });
}

/** Opens a page as it was left. Returns whether there is such a page. */
export function openPage(page: PageId): boolean {
  if (page === activePage) return true;
  const pageCards = getPageCards(page);
  const card = pageCards.find((candidate) => candidate.id === pageViews.get(page)?.cardId) ?? pageCards[0];
  if (!card) return false;
  moveTo(card.id);
  notify();
  return true;
}

/** Where a new frame of the app goes: beside the design that is open, or else with the app. */
function routeFramePage(): PageId | undefined {
  return isDesignPage(activePage) ? activePage : undefined;
}

function openingWidth(width: number): number {
  return getCanvasPresentation() === "focus" ? Math.max(200, visibleViewport().width) : width;
}

export function addCanvasCard(url: string, title?: string, { undoable = true }: { undoable?: boolean } = {}): CanvasCard {
  const before = cards;
  const lastSize = lastUsedCardSize ?? defaultViewportSize();
  const size = { width: openingWidth(lastSize.width), height: lastSize.height };
  const page = routeFramePage();
  const pos = nextCardPosition(getPageCards(page ?? MAIN_PAGE), CARD_GAP);
  const card: CanvasCard = {
    id: `card-${++cardIdCounter}`,
    content: { kind: "route", url },
    title: title ?? null,
    ...(page ? { page } : {}),
    x: pos.x,
    y: pos.y,
    width: size.width,
    height: size.height,
  };
  cards = [...cards, card];
  lastUsedCardSize = { width: size.width, height: size.height };
  if (undoable) recordCreation(before, [card]);
  notify();
  return card;
}

let activateHistoryCard: (cardId: string) => void = () => undefined;

export function setCanvasHistoryActivator(activate: (cardId: string) => void): void {
  activateHistoryCard = activate;
}

export function revealCanvasCard(cardId: string): void {
  selectCard(cardId);
  const bounds = selectedBounds([cardId]);
  if (bounds) placeBoardCamera(fitCamera(bounds, visibleViewport(), FIT_ALL_PADDING) ?? getBoardCamera());
}

/** `release` lets go of what was made for the cards, once their creation was undone for good. */
function recordCreation(before: readonly CanvasCard[], created: readonly CanvasCard[], release?: () => void): void {
  let undone = false;
  const createdIds = new Set(created.map((card) => card.id));
  const after = cards.map((card) => ({ ...card }));
  const oldFocus = selectedCardId ?? focusedCardId ?? before[0]?.id;
  const shifts = layoutShifts(before, cards);
  const restore = (redo: boolean) => {
    undone = !redo;
    if (!redo) {
      for (const [index, recorded] of after.entries()) {
        const current = createdIds.has(recorded.id) && cards.find((card) => card.id === recorded.id);
        if (current) after[index] = { ...current };
      }
    }
    cards = applyLayoutShifts(cards.filter((card) => !createdIds.has(card.id)), shifts, redo);
    if (redo) cards = reinsertInRecordedOrder(cards, after, createdIds);
    // The frame that a design was made from comes with it, but the design is what was made.
    const focus = redo ? (created.find((card) => iterationId(card.content)) ?? created[0])?.id : oldFocus;
    const target = cards.find((card) => card.id === focus) ?? cards[0];
    moveTo(target?.id ?? null);
    if (target) {
      activateHistoryCard(target.id);
      focusCanvasCards([target.id]);
    }
    notify();
  };
  recordCanvasChange({
    cardIds: [...createdIds],
    undo: () => restore(false),
    redo: () => restore(true),
    dispose: () => { if (undone) release?.(); },
  });
}

function selectFallbackAfterRemoval(removedIds: ReadonlySet<string>): void {
  for (const page of pageViews.keys()) if (getPageCards(page).length === 0) pageViews.delete(page);
  const fallbackId = (getPageCards()[0] ?? getPageCards(MAIN_PAGE)[0] ?? cards[0])?.id ?? null;
  if (removedIds.has(focusedCardId ?? "")) moveTo(fallbackId);
  else if (removedIds.has(selectedCardId ?? "")) selectedCardId = fallbackId;
}

function recordRemoval(before: readonly CanvasCard[], removed: CanvasCard, removedIds: ReadonlySet<string>): void {
  let snapshot = before;
  recordCanvasChange({
    cardIds: [...removedIds],
    undo: () => {
      cards = reinsertInRecordedOrder(cards, snapshot, removedIds);
      selectCard(removed.id);
      activateHistoryCard(removed.id);
      focusCanvasCards([removed.id]);
    },
    redo: () => {
      snapshot = snapshot.map((card) => removedIds.has(card.id) ? cards.find((current) => current.id === card.id) ?? card : card);
      cards = cards.filter((card) => !removedIds.has(card.id));
      selectFallbackAfterRemoval(removedIds);
      notify();
    },
    dispose: () => undefined,
  });
}

/** Without its last design, the page of a design has nothing left to compare the app with. */
function removedTogether(removed: CanvasCard): ReadonlySet<string> {
  const page = cardPage(removed);
  const others = getPageCards(page).filter((card) => card.id !== removed.id);
  const goes = isDesignPage(page) && !others.some((card) => iterationId(card.content));
  return new Set([removed.id, ...(goes ? others.map((card) => card.id) : [])]);
}

/** Takes a card off the canvas. What it shows stays where it is, a design's file included. */
export function removeCanvasCard(id: string, { undoable = false }: { undoable?: boolean } = {}): void {
  if (!frameLifecycle().canEdit()) return;
  const removed = cards.find((card) => card.id === id);
  if (!removed) return;
  const before = cards;
  const removedIds = removedTogether(removed);
  if (!undoable) removedIds.forEach((removedId) => discardCanvasHistory(removedId));
  cards = cards.filter((card) => !removedIds.has(card.id));
  selectFallbackAfterRemoval(removedIds);
  if (undoable) recordRemoval(before, removed, removedIds);
  notify();
}

let missingDesigns: ReadonlySet<string> = new Set();
/** Unknown until every flow file was read once. */
let flowFiles: ReadonlySet<string> | null = null;

/** Designs on the canvas whose file is gone, deleted or on another branch. */
export function setMissingDesigns(ids: ReadonlySet<string>): void {
  if (ids.size === missingDesigns.size && [...ids].every((id) => missingDesigns.has(id))) return;
  missingDesigns = ids;
  notify();
}

/** Whether the file behind a card is gone. The card keeps its place, since the file may come back. */
export function isFileMissing(card: CanvasCard): boolean {
  const artifactId = iterationId(card.content);
  if (artifactId) return missingDesigns.has(artifactId);
  const flow = flowStateOf(card.content);
  return !!flow && flowFiles !== null && !flowFiles.has(flow.flowId);
}

export function useFileMissing(card: CanvasCard): boolean {
  const read = (): boolean => isFileMissing(card);
  return useSyncExternalStore(subscribe, read, read);
}

/** Takes away a card whose file is gone. The states of a flow are one file, so they go together. */
export function clearMissingCard(id: string): void {
  const card = cards.find((candidate) => candidate.id === id);
  if (!card || !isFileMissing(card)) return;
  const page = cardPage(card);
  const cleared = isFlowPage(page) ? getPageCards(page) : [card];
  batchCanvasChanges(() => cleared.forEach((candidate) => removeCanvasCard(candidate.id)));
}

export function canRemoveCanvasCard(id: string): boolean {
  const card = cards.find((candidate) => candidate.id === id);
  return !!card && canRemoveCard(card, cards);
}

export function useCanRemoveCanvasCard(id: string): boolean {
  const read = (): boolean => canRemoveCanvasCard(id);
  return useSyncExternalStore(subscribe, read, read);
}

export function activateIframeWorkspace(
  url: string,
  viewport: { width: number; height: number },
  options: { replaceActiveCard?: boolean; preserveIterationFocus?: boolean; undoable?: boolean; fillBoardWidth?: boolean } = {},
): CanvasCard | null {
  const normalized = normalizeUrl(url);
  if (!normalized || normalized.origin !== window.location.origin) return null;
  const targetHref = new URL(url).href;

  const active = cards.find((card) => card.id === (selectedCardId ?? focusedCardId));
  const shows = (card: CanvasCard): boolean => {
    const route = normalizeUrl(contentSourceUrl(card.content));
    return !!route && normalizedUrlKey(route) === normalizedUrlKey(normalized);
  };
  // The address follows the open page where it can, so an address that is not new is a reload.
  if (options.preserveIterationFocus && active
    && (active.content.kind === "iteration" || cardPage(active) !== MAIN_PAGE)
    && (shows(active) || (cardPage(active) !== MAIN_PAGE && getPageCards(MAIN_PAGE).some(shows)))) {
    moveTo(active.id);
    notify();
    return active;
  }
  if (options.replaceActiveCard && active?.content.kind === "route" && cardPage(active) === MAIN_PAGE) {
    const oldRoute = normalizeUrl(contentSourceUrl(active.content));
    const changedRoute = !oldRoute || normalizedUrlKey(oldRoute) !== normalizedUrlKey(normalized);
    const next = {
      ...active,
      content: {
        kind: "route" as const,
        url: targetHref,
        ...(contentSourceUrl(active.content) !== targetHref ? { navigationUrl: targetHref } : {}),
      },
      ...(changedRoute ? { title: null, entrance: undefined } : {}),
    };
    cards = cards.map((card) => card.id === active.id ? next : card);
    moveTo(active.id);
    notify();
    return next;
  }
  const focused = getPageCards(MAIN_PAGE).find((card) => card.id === focusedCardId);
  const focusedUrl = focused?.content.kind === "route" ? normalizeUrl(focused.content.url) : null;
  const existing = focused && focusedUrl
    && normalizedUrlKey(focusedUrl) === normalizedUrlKey(normalized)
    ? focused
    : getPageCards(MAIN_PAGE).find((card) => card.content.kind === "route" && card.content.url === targetHref) ?? findCardByNormalizedUrl(normalized);
  if (existing) {
    let activated = existing;
    if (contentSourceUrl(existing.content) !== targetHref) {
      activated = { ...existing, content: { kind: "route", url: targetHref, navigationUrl: targetHref } };
      cards = cards.map((card) => card.id === existing.id ? activated : card);
    }
    moveTo(existing.id);
    notify();
    return activated;
  }

  if (getPageCards(MAIN_PAGE).length === 0) {
    const width = Math.max(200, options.fillBoardWidth ? viewport.width : viewport.width - PRIMARY_CARD_INSET * 2);
    const height = Math.max(150, viewport.height - PRIMARY_CARD_INSET * 2);
    const card: CanvasCard = {
      id: `card-${++cardIdCounter}`,
      content: { kind: "route", url: targetHref },
      title: null,
      x: 0,
      y: 0,
      width,
      height,
    };
    cards = [card, ...cards];
    lastUsedCardSize = { width, height };
    moveTo(card.id);
    placeBoardCamera({ x: PRIMARY_CARD_INSET, y: PRIMARY_CARD_INSET, zoom: 1 });
    notify();
    return card;
  }

  if (activePage !== MAIN_PAGE) openPage(MAIN_PAGE);
  const card = addCanvasCard(targetHref, undefined, { undoable: options.undoable });
  moveTo(card.id);
  focusCanvasCards([card.id], viewport);
  return card;
}

let boardViewport: (() => { width: number; height: number } | null) | null = null;

export function setBoardViewportProvider(provider: (() => { width: number; height: number } | null) | null): void {
  boardViewport = provider;
}

function visibleViewport(): { width: number; height: number } {
  return boardViewport?.() ?? windowViewport();
}

export function getVisibleBoardViewport(): { width: number; height: number } {
  return visibleViewport();
}

export interface ComponentGroup {
  readonly id: string;
  readonly name: string;
  /** The components on its sheet, in order. */
  readonly members: readonly string[];
  /** Made only once somebody asks for one of its components. */
  readonly onDemand?: boolean;
}

const COMPONENT_GROUP_GAP = 160;
const COMPONENT_SHEET_WIDTH = { min: 1000, perColumn: 640, max: 4800 } as const;
const COMPONENT_SHEET_HEIGHT = 800;

/** A sheet grows about as wide as it is tall. */
function componentSheetWidth(members: number): number {
  const { min, perColumn, max } = COMPONENT_SHEET_WIDTH;
  return Math.min(max, Math.max(min, Math.ceil(Math.sqrt(members)) * perColumn));
}

/** Brings the component page in line with the library: one sheet for each group, side by side. */
export function syncComponentCards(groups: readonly ComponentGroup[], wantedGroupId?: string): void {
  const groupOf = (card: CanvasCard) => card.content.kind === "component" ? card.content.groupId : null;
  const wanted = groups.filter((group) => group.members.length > 0
    && (!group.onDemand || group.id === wantedGroupId || cards.some((card) => groupOf(card) === group.id)));
  const ids = new Set(wanted.map((group) => group.id));
  const gone = new Set(getPageCards(COMPONENTS_PAGE).filter((card) => !ids.has(groupOf(card)!)).map((card) => card.id));
  let changed = gone.size > 0;
  let next = changed ? cards.filter((card) => !gone.has(card.id)) : cards;
  for (const { id, name, members } of wanted) {
    const existing = next.find((card) => groupOf(card) === id);
    const content: FrameContent = { kind: "component", groupId: id, name, members };
    if (existing) {
      if (JSON.stringify(existing.content) === JSON.stringify(content)) continue;
      next = next.map((card) => card === existing ? { ...card, title: name, content } : card);
    } else {
      const { x, y } = nextCardPosition(getPageCards(COMPONENTS_PAGE, next), COMPONENT_GROUP_GAP);
      next = [...next, { id: `card-${++cardIdCounter}`, content, title: name, x, y, width: componentSheetWidth(members.length), height: COMPONENT_SHEET_HEIGHT }];
    }
    changed = true;
  }
  if (!changed) return;
  cards = next;
  selectFallbackAfterRemoval(gone);
  notify();
}

export function getComponentCard(componentId: string): CanvasCard | undefined {
  return cards.find((card) => card.content.kind === "component" && card.content.members.includes(componentId));
}

/** A sheet is as large as what it holds, which it only knows once that is drawn. */
export function fitComponentCard(id: string, size: { width: number; height: number }): void {
  const card = cards.find((candidate) => candidate.id === id);
  if (card?.content.kind !== "component") return;
  const width = Math.max(card.width, Math.ceil(size.width));
  const height = Math.max(120, Math.ceil(size.height));
  if (width === card.width && height === card.height) return;
  cards = cards.map((candidate) => candidate.id === id ? { ...card, width, height } : candidate);
  if (width !== card.width) {
    const moved = new Map(pushOverlappingCards(getPageCards(COMPONENTS_PAGE), new Set([id]), COMPONENT_GROUP_GAP).map((item) => [item.id, item]));
    cards = cards.map((candidate) => moved.get(candidate.id) ?? candidate);
  }
  notify();
}

/** Shows part of a card, such as one component on its sheet. */
export function revealCardArea(id: string, area: FrameGeometry): void {
  const card = cards.find((candidate) => candidate.id === id);
  if (!card) return;
  const bounds = { minX: card.x + area.x, minY: card.y + area.y, maxX: card.x + area.x + area.width, maxY: card.y + area.y + area.height };
  const camera = fitCamera(bounds, visibleViewport(), FIT_ALL_PADDING);
  if (camera) placeBoardCamera(camera.zoom > 1 ? centerCamera(bounds, 1, visibleViewport()) : camera);
}

export function updateCardTitle(id: string, title: string): void {
  cards = cards.map((c) => (c.id === id ? { ...c, title } : c));
  notify();
}

export function updateCardUrl(id: string, url: string): void {
  cards = cards.map((c) => {
    if (c.id !== id || c.content.kind !== "route") return c;
    if (c.content.flowState) return { ...c, content: { kind: "route", url: flowRouteUrl(c.content.flowState), flowState: c.content.flowState } };
    return { ...c, content: { kind: "route", url } };
  });
  notify();
}

export function navigateCard(id: string, url: string): void {
  cards = cards.map((c) => c.id === id && c.content.kind === "route"
    ? { ...c, title: null, content: { kind: "route", url, navigationUrl: url, ...(c.content.flowState ? { flowState: c.content.flowState } : {}) } }
    : c);
  notify();
}

export function duplicateCard(sourceId: string): CanvasCard | null {
  const before = cards;
  const source = cards.find((c) => c.id === sourceId);
  if (!source || source.content.kind !== "route") return null;
  const lastSize = lastUsedCardSize ?? { width: source.width, height: source.height };
  const size = { width: openingWidth(lastSize.width), height: lastSize.height };
  // A copy of a flow state is a plain page of the app, so it goes with the app.
  const beside = !source.content.flowState;
  const position = beside ? { x: source.x + source.width + CARD_GAP, y: source.y } : nextCardPosition(getPageCards(MAIN_PAGE), CARD_GAP);
  const card: CanvasCard = {
    id: `card-${++cardIdCounter}`,
    content: { kind: "route", url: source.content.url },
    entrance: "linked",
    title: source.title,
    ...(beside && source.page ? { page: source.page } : {}),
    ...position,
    width: size.width,
    height: size.height,
  };
  const index = cards.indexOf(source);
  cards = [...cards.slice(0, index + 1), card, ...cards.slice(index + 1)];
  if (beside) {
    const pushed = new Map(pushOverlappingCards(getPageCards(cardPage(card)), new Set([source.id, card.id]), CARD_GAP).map((item) => [item.id, item]));
    cards = cards.map((candidate) => pushed.get(candidate.id) ?? candidate);
  }
  lastUsedCardSize = { width: size.width, height: size.height };
  recordCreation(before, [card]);
  notify();
  return cards.find((c) => c.id === card.id)!;
}

export function findCardByArtifactId(artifactId: string): CanvasCard | undefined {
  return cards.find((card) => card.content.kind === "iteration" && card.content.artifactId === artifactId);
}

function artifactCard(artifact: HtmlArtifactMetadata, page: PageId, position: { x: number; y: number }): CanvasCard {
  return {
    id: `card-${++cardIdCounter}`,
    content: { kind: "iteration", artifactId: artifact.id, sourceUrl: artifactSourceUrl(artifact.sourceUrl, window.location.origin) },
    title: artifact.title || null,
    page,
    x: position.x,
    y: position.y,
    width: Math.max(320, Math.round(artifact.viewport.width)),
    height: Math.max(240, Math.round(artifact.viewport.height)),
    entrance: "iteration",
    animateEntrance: false,
  };
}

/** The page of the app that a design is for, placed to its left. The root is also what a design for no page says. */
function sourceCard(design: CanvasCard): CanvasCard | null {
  const url = contentSourceUrl(design.content);
  if (new URL(url).pathname === "/") return null;
  return {
    id: `card-${++cardIdCounter}`,
    content: { kind: "route", url },
    title: null,
    page: design.page,
    x: design.x - CARD_GAP - design.width,
    y: design.y,
    width: design.width,
    height: design.height,
  };
}

/** Opens a design that is on disk but not on the canvas, on a page of its own. */
export function addCanvasArtifact(artifact: HtmlArtifactMetadata): CanvasCard {
  const existing = findCardByArtifactId(artifact.id);
  if (existing) return existing;
  const before = cards;
  const card = artifactCard(artifact, designPage(artifact.id), { x: 0, y: 0 });
  const source = sourceCard(card);
  const created = source ? [source, card] : [card];
  cards = [...cards, ...created];
  recordCreation(before, created);
  notify();
  return card;
}

const ARRIVAL_ROW_MS = 120_000;
let arrivalRow: { readonly cardId: string; readonly at: number } | null = null;

/** Designs for the same page of the app that arrive together share a page, so that they can be compared. */
export function placeArrivedArtifacts(artifacts: readonly HtmlArtifactMetadata[]): CanvasCard[] {
  const placing = artifacts.filter((artifact) => !findCardByArtifactId(artifact.id));
  if (placing.length === 0) return [];
  const before = cards;
  const now = Date.now();
  const rows = new Map<string, CanvasCard>();
  const recent = arrivalRow && now - arrivalRow.at < ARRIVAL_ROW_MS && cards.find((card) => card.id === arrivalRow!.cardId);
  if (recent) rows.set(contentSourceUrl(recent.content), recent);
  const placed: CanvasCard[] = [];
  for (const artifact of placing) {
    const source = artifactSourceUrl(artifact.sourceUrl, window.location.origin);
    const previous = rows.get(source);
    const page = previous ? cardPage(previous) : designPage(artifact.id);
    const y = previous?.y ?? 0;
    const row = getPageCards(page).filter((card) => card.y === y);
    const card = artifactCard(artifact, page, { x: row.length ? Math.max(...row.map((other) => other.x + other.width)) + CARD_GAP : 0, y });
    const companion = previous ? null : sourceCard(card);
    cards = [...cards, ...(companion ? [companion] : []), card];
    rows.set(source, card);
    placed.push(card);
  }
  arrivalRow = { cardId: placed.at(-1)!.id, at: now };
  recordCreation(before, cards.slice(before.length));
  notify();
  return placed;
}

/**
 * Places an unlinked copy of a card. One made from the app gets a page of its own, and the frame it was made from comes
 * along; one made on the page of a design joins that page.
 */
export function addCanvasIteration(sourceId: string, artifactId: string, position?: { x: number; y: number }, animateEntrance = true): CanvasCard | null {
  const before = cards;
  const source = cards.find((card) => card.id === sourceId);
  if (!source || source.content.kind === "component") return null;
  const joins = isDesignPage(cardPage(source));
  const page = joins ? cardPage(source) : designPage(artifactId);
  const { width, height } = source;
  // As the file is called.
  const title = getCanvasCardLabel(source);
  const place = joins ? position ?? iterationPosition(getPageCards(page), source, CARD_GAP) : { x: width + CARD_GAP, y: 0 };
  const iteration: CanvasCard = {
    id: `card-${++cardIdCounter}`, content: { kind: "iteration", sourceUrl: contentSourceUrl(source.content), artifactId }, title, page,
    width, height, ...place, entrance: "iteration", animateEntrance: joins && animateEntrance,
  };
  const companion: CanvasCard | null = joins ? null : { id: `card-${++cardIdCounter}`, content: source.content, title: source.title, page, x: 0, y: 0, width, height };
  const created = companion ? [companion, iteration] : [iteration];
  cards = [...cards, ...created];
  recordCreation(before, created, () => frameLifecycle().release(iteration.content, cards.map((card) => card.content)));
  notify();
  return iteration;
}

export function resizeCard(
  id: string,
  width: number,
  height: number,
  position?: { readonly x: number; readonly y: number },
): void {
  cards = cards.map((c) => (c.id === id
    ? { ...c, width, height, ...(position ? { x: position.x, y: position.y } : {}) }
    : c));
  lastUsedCardSize = { width, height };
  notify();
}

export function fitAllCards(viewport?: { width: number; height: number }): void {
  const bounds = selectedBounds(getPageCards().map((card) => card.id));
  if (!bounds) return;
  placeBoardCamera(fitCamera(bounds, viewport ?? windowViewport(), FIT_ALL_PADDING) ?? DEFAULT_CAMERA);
}

export function focusCanvasCards(
  cardIds: readonly string[],
  viewport?: { width: number; height: number },
): boolean {
  const bounds = selectedBounds(cardIds);
  if (!bounds) return false;
  placeBoardCamera(centerCamera(bounds, getBoardCamera().zoom, viewport ?? windowViewport()));
  return true;
}

function selectedBounds(cardIds: readonly string[]): Bounds | null {
  const selectedIds = new Set(cardIds);
  const selected = cards.filter((card) => selectedIds.has(card.id));
  return selected.length ? boundsOf(selected) : null;
}

function windowViewport(): { width: number; height: number } {
  return { width: window.innerWidth, height: window.innerHeight };
}

export function findCardByNormalizedUrl(
  normalized: NormalizedUrl,
): CanvasCard | undefined {
  return getPageCards(MAIN_PAGE).find((c) => {
    if (c.content.kind !== "route") return false;
    const n = normalizeUrl(c.content.url);
    if (!n) return false;
    return normalizedUrlKey(n) === normalizedUrlKey(normalized);
  });
}

export function focusCard(id: string): void {
  moveTo(id);
  notify();
}

export function getFocusedCardId(): string | null {
  return focusedCardId;
}

export function selectCard(id: string): void {
  moveTo(id);
  notify();
}

export function deselectCard(): void {
  selectedCardId = null;
  notify();
}

export function getSelectedCardId(): string | null {
  return selectedCardId;
}

export function useSelectedCardId(): string | null {
  return useSyncExternalStore(subscribe, getSelectedCardId, getSelectedCardId);
}

export function useFocusedCardId(): string | null {
  return useSyncExternalStore(subscribe, getFocusedCardId, getFocusedCardId);
}

export function setCardPosition(id: string, x: number, y: number): void {
  cards = cards.map((c) => (c.id === id ? { ...c, x, y } : c));
  notify();
}

function cardGeometry(id: string): FrameGeometry | null {
  const card = cards.find((candidate) => candidate.id === id);
  return card ? { x: card.x, y: card.y, width: card.width, height: card.height } : null;
}

export function beginCardGeometryChange(id: string): () => void {
  const before = cardGeometry(id);
  let committed = false;
  return () => {
    if (committed || !before) return;
    committed = true;
    const after = cardGeometry(id);
    if (!after || (after.x === before.x && after.y === before.y && after.width === before.width && after.height === before.height)) return;
    const restore = (geometry: FrameGeometry) => {
      if (!cards.some((card) => card.id === id)) return;
      cards = cards.map((card) => card.id === id ? { ...card, ...geometry } : card);
      selectCard(id);
      activateHistoryCard(id);
    };
    recordCanvasChange({
      cardIds: [id],
      undo: () => restore(before),
      redo: () => restore(after),
      dispose: () => undefined,
    });
  };
}

export function hydrateCanvasStore(
  newCards: CanvasCard[],
  newCamera: CanvasCamera,
  restoredFocusedCardId: string | null = null,
  restoredPresentation: CanvasPresentation = "focus",
  restoredPageViews: ReadonlyMap<PageId, PageView> = new Map(),
): void {
  cards = newCards;
  pageViews = new Map(restoredPageViews);
  arrivalRow = null;
  focusedCardId = newCards.some((card) => card.id === restoredFocusedCardId)
    ? restoredFocusedCardId
    : null;
  const focused = newCards.find((card) => card.id === focusedCardId);
  activePage = focused ? cardPage(focused) : MAIN_PAGE;
  selectedCardId = null;
  const lastCard = newCards.at(-1);
  lastUsedCardSize = lastCard
    ? { width: lastCard.width, height: lastCard.height }
    : null;
  if (newCards.length > 0) {
    let maxNum = 0;
    for (const c of newCards) {
      const match = /^card-(\d+)$/.exec(c.id);
      if (match) {
        const n = Number(match[1]);
        if (n > maxNum) maxNum = n;
      }
    }
    cardIdCounter = Math.max(cardIdCounter, maxNum);
  }
  restoreCanvasView({ presentation: restoredPresentation, camera: newCamera });
  notify();
}

export {
  subscribe,
  getCards,
  getCards as getCanvasCards,
};

export function useCanvasCards(): CanvasCard[] {
  return useSyncExternalStore(subscribe, getCards, getCards);
}

export function useCanvasCardLabel(card: CanvasCard): string {
  const label = (): string => getCanvasCardLabel(card);
  return useSyncExternalStore(subscribe, label, label);
}

function frameRoute(card: CanvasCard): { key: string; label: string } {
  const sourceUrl = contentSourceUrl(card.content);
  const normalized = normalizeUrl(sourceUrl);
  if (!normalized) return { key: sourceUrl, label: sourceUrl };
  return {
    key: `${normalized.origin}${normalized.pathname}`,
    label: normalized.pathname,
  };
}

export function getCanvasCardLabel(card: CanvasCard, frameCards: readonly CanvasCard[] = getPageCards(cardPage(card))): string {
  const route = frameRoute(card);
  const candidates = frameCards.some((candidate) => candidate.id === card.id) ? frameCards : [...frameCards, card];
  const matchingFrames = candidates.filter((candidate) => frameRoute(candidate).key === route.key);
  const matchingKind = matchingFrames.filter((candidate) => candidate.content.kind === card.content.kind);
  const number = matchingKind.findIndex((candidate) => candidate.id === card.id) + 1;

  if (card.content.kind === "component") return card.content.name;
  const flowState = flowStateOf(card.content);
  if (flowState) return flowState.tag ? `${flowState.label} · ${flowState.tag}` : flowState.label;
  if (card.content.kind === "iteration") return `${route.label} · Unlinked frame ${number}`;
  return number === 1 ? route.label : `${route.label} · Copy ${number}`;
}

export function flowStateBinding(flow: FlowDefinition, state: FlowState): FlowStateBinding {
  return {
    flowId: flow.id,
    stateId: state.id,
    flowTitle: flow.title,
    label: state.label,
    ...(state.tag ? { tag: state.tag } : {}),
    route: state.route,
    ...(state.expectRoute ? { expectRoute: state.expectRoute } : {}),
    scenario: {
      ...(state.seed ? { seed: state.seed } : {}),
      ...(state.network ? { network: state.network } : {}),
      ...(state.allowMutations ? { allowMutations: true } : {}),
      ...(state.hideStorage ? { hideStorage: state.hideStorage } : {}),
      ...(state.allowRealtime ? { allowRealtime: true } : {}),
    },
    steps: state.steps ?? [],
  };
}

export function getFlowCards(flowId: string): readonly CanvasCard[] {
  return getPageCards(flowPage(flowId));
}

function flowStateCard(flow: FlowDefinition, state: FlowState, x: number, y: number, size: { width: number; height: number }): CanvasCard {
  return {
    id: `card-${++cardIdCounter}`,
    content: { kind: "route", url: flowRouteUrl(flowStateBinding(flow, state)), flowState: flowStateBinding(flow, state) },
    title: state.label,
    x,
    y,
    width: size.width,
    height: size.height,
  };
}

const FLOW_ENTRANCE_MS = 1600;
const enteringCards = new Map<string, { column: number; until: number }>();

export function getCardEntrance(cardId: string): number | undefined {
  const entrance = enteringCards.get(cardId);
  if (!entrance) return undefined;
  if (Date.now() < entrance.until) return entrance.column;
  enteringCards.delete(cardId);
  return undefined;
}

/** Opens the page of a flow, as it was left or at one of its states. */
export function openFlowCards(flow: FlowDefinition, focusStateId?: string): void {
  if (getFlowCards(flow.id).length === 0) {
    const size = flow.viewport ?? FLOW_DEFAULT_VIEWPORT;
    const grid = flowGrid(flow);
    const until = Date.now() + FLOW_ENTRANCE_MS;
    cards = [...cards, ...flow.states.map((state) => {
      const place = grid.get(state.id) ?? { column: 0, row: 0 };
      const card = flowStateCard(
        flow,
        state,
        place.column * (size.width + FLOW_FRAME_GAP),
        place.row * (size.height + FLOW_ROW_GAP),
        size,
      );
      enteringCards.set(card.id, { column: place.column, until });
      return card;
    })];
  }
  const state = focusStateId && getFlowCards(flow.id).find((card) => flowStateOf(card.content)?.stateId === focusStateId);
  if (!state) {
    openPage(flowPage(flow.id));
    return notify();
  }
  moveTo(state.id);
  setCanvasPresentation("canvas");
  notify();
  const bounds = selectedBounds([state.id]);
  if (bounds) placeBoardCamera(fitCamera(bounds, visibleViewport(), FIT_ALL_PADDING) ?? getBoardCamera());
}

const FLOW_TITLE_ROOM = 104;

function fitFlowCamera(bounds: Bounds, viewport: { width: number; height: number }): CanvasCamera | null {
  const fit = fitCamera(bounds, { width: viewport.width, height: viewport.height - FLOW_TITLE_ROOM }, FIT_ALL_PADDING);
  if (!fit) return null;
  const { zoom } = fit;
  const tooWide = (bounds.maxX - bounds.minX) * zoom > viewport.width - FIT_ALL_PADDING * 2;
  const tooTall = (bounds.maxY - bounds.minY) * zoom > viewport.height - FLOW_TITLE_ROOM - FIT_ALL_PADDING * 2;
  return {
    x: tooWide ? FIT_ALL_PADDING - bounds.minX * zoom : fit.x,
    y: tooTall ? FIT_ALL_PADDING + FLOW_TITLE_ROOM - bounds.minY * zoom : fit.y + FLOW_TITLE_ROOM,
    zoom,
  };
}

/**
 * Brings the cards of flows in line with the project's flow files. `complete` says that every file was read, so that a
 * flow that is not listed has no file, such as after changing branch.
 */
export function syncFlowCards(flows: readonly FlowDefinition[], { complete = true }: { complete?: boolean } = {}): void {
  batchCanvasChanges(() => {
    const ids = flows.map((flow) => flow.id);
    if (complete) flowFiles = new Set(ids);
    else if (flowFiles) flowFiles = new Set([...flowFiles, ...ids]);
    notify();
    // Before the ones that are gone go, so that a flow whose states were all renamed keeps its page open.
    for (const flow of flows) {
      const opened = getFlowCards(flow.id);
      if (opened.length === 0) continue;
      const seen = new Set(opened.map((card) => flowStateOf(card.content)?.stateId));
      const added = flow.states.filter((state) => !seen.has(state.id));
      if (added.length === 0) continue;
      const size = opened[0]!;
      let x = Math.max(...opened.map((card) => card.x + card.width)) + FLOW_FRAME_GAP;
      for (const state of added) {
        cards = [...cards, flowStateCard(flow, state, x, size.y, size)];
        x += size.width + FLOW_FRAME_GAP;
      }
      notify();
    }
    for (const card of cards) {
      const current = flowStateOf(card.content);
      if (!current) continue;
      const flow = flows.find((candidate) => candidate.id === current.flowId);
      const state = flow?.states.find((candidate) => candidate.id === current.stateId);
      if (!flow) continue;
      if (!state) {
        removeCanvasCard(card.id);
        continue;
      }
      const next = flowStateBinding(flow, state);
      if (JSON.stringify(next) === JSON.stringify(current)) continue;
      const content: FrameContent = { kind: "route", url: flowRouteUrl(next), flowState: next };
      cards = cards.map((candidate) => candidate.id === card.id ? { ...candidate, content, title: state.label } : candidate);
      notify();
    }
  });
}
