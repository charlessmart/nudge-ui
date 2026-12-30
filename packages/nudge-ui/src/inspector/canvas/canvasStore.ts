import type { FrameContent } from "./frameContent.ts";
import { artifactSourceUrl, type HtmlArtifactMetadata } from "../../transport/artifacts.ts";
import { iterationId, contentSourceUrl, flowRouteUrl, flowStateOf, type FlowStateBinding } from "./frameContent.ts";
import type { FlowDefinition, FlowState } from "../../transport/flows.ts";
import { FLOW_DEFAULT_VIEWPORT, FLOW_FRAME_GAP, FLOW_ROW_GAP, flowGrid } from "../flows/flowLayout.ts";
import { canRemoveCard, cardPage, COMPONENTS_PAGE, isAppCard, MAIN_PAGE, type PageId } from "./canvasPages.ts";
import { designFile, designPlace, flowFile, placeOf, rememberPlace } from "./places.ts";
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
  isSamePlace,
  layoutShifts,
  pushOverlappingCards,
  reinsertInRecordedOrder,
  iterationPosition,
  rowEnd,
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
}

export const CARD_GAP = 40;
/** Above what is put under everything else, with room for the title of a flow. */
const BLOCK_GAP = 400;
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
/** Where the focused card is. Only `moveTo` and hydration change it. */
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

/** How the canvas was left when a component opened, so that going back to it feels like it never went away. */
export interface CanvasView {
  readonly camera: CanvasCamera;
  readonly presentation: CanvasPresentation;
  readonly cardId: string | null;
}

let canvasView: CanvasView | null = null;

export function getActivePage(): PageId {
  return activePage;
}

export function useActivePage(): PageId {
  return useSyncExternalStore(subscribe, getActivePage, getActivePage);
}

export function getPageCards(page: PageId = activePage, from: readonly CanvasCard[] = cards): CanvasCard[] {
  return from.filter((card) => cardPage(card) === page);
}

/** Only while a component is open. */
export function getCanvasView(): CanvasView | null {
  return canvasView;
}

/** Selects a card, and opens or leaves the component that this takes. */
function moveTo(cardId: string | null): void {
  const left = focusedCardId;
  focusedCardId = cardId;
  selectedCardId = cardId;
  const card = cards.find((candidate) => candidate.id === cardId);
  const page = card ? cardPage(card) : MAIN_PAGE;
  if (page === activePage) return;
  activePage = page;
  if (page === COMPONENTS_PAGE) canvasView = { camera: getBoardCamera(), presentation: getCanvasPresentation(), cardId: left };
  const view = page === MAIN_PAGE ? canvasView : null;
  if (page === MAIN_PAGE) canvasView = null;
  restoreCanvasView(view ?? {
    presentation: "focus",
    camera: fitCamera(boundsOf(getPageCards()), visibleViewport(), FIT_ALL_PADDING) ?? DEFAULT_CAMERA,
  });
}

function fallbackCard(): CanvasCard | undefined {
  const onCanvas = getPageCards(MAIN_PAGE);
  return onCanvas.find(isAppCard) ?? onCanvas[0];
}

/** Goes back from a component to the canvas as it was left. */
export function returnToCanvas(): void {
  if (activePage === MAIN_PAGE) return;
  const card = cards.find((candidate) => candidate.id === canvasView?.cardId) ?? fallbackCard();
  if (!card) return;
  moveTo(card.id);
  notify();
}

/** Beside the frames of the app, in the same row. */
function nextAppPosition(height: number): { x: number; y: number } {
  const y = fallbackCard()?.y ?? 0;
  return { x: rowEnd(getPageCards(MAIN_PAGE), y, height, CARD_GAP), y };
}

function underEverything(): { x: number; y: number } {
  const onCanvas = getPageCards(MAIN_PAGE);
  if (onCanvas.length === 0) return { x: 0, y: 0 };
  const { minX, maxY } = boundsOf(onCanvas);
  return { x: minX, y: maxY + BLOCK_GAP };
}

/** Whether nothing else came to where these frames were. Frames that only overlap in part were put there by hand. */
function areFree(frames: readonly FrameGeometry[]): boolean {
  const onCanvas = getPageCards(MAIN_PAGE);
  return !frames.some((frame) => onCanvas.some((card) => isSamePlace(frame, card)));
}

function openingWidth(width: number): number {
  return getCanvasPresentation() === "focus" ? Math.max(200, visibleViewport().width) : width;
}

export function addCanvasCard(url: string, title?: string, { undoable = true }: { undoable?: boolean } = {}): CanvasCard {
  const before = cards;
  const lastSize = lastUsedCardSize ?? defaultViewportSize();
  const size = { width: openingWidth(lastSize.width), height: lastSize.height };
  const pos = nextAppPosition(size.height);
  const card: CanvasCard = {
    id: `card-${++cardIdCounter}`,
    content: { kind: "route", url },
    title: title ?? null,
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
      rememberPlace(after.filter((card) => createdIds.has(card.id)));
    }
    cards = applyLayoutShifts(cards.filter((card) => !createdIds.has(card.id)), shifts, redo);
    if (redo) cards = reinsertInRecordedOrder(cards, after, createdIds);
    const focus = redo ? created[0]?.id : oldFocus;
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
  const fallbackId = (fallbackCard() ?? cards[0])?.id ?? null;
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
      rememberPlace(cards.filter((card) => removedIds.has(card.id)));
      cards = cards.filter((card) => !removedIds.has(card.id));
      selectFallbackAfterRemoval(removedIds);
      notify();
    },
    dispose: () => undefined,
  });
}

/** The states of a flow are one file, so they go together. */
function removedTogether(removed: CanvasCard): readonly CanvasCard[] {
  const flow = flowStateOf(removed.content);
  return flow ? getFlowCards(flow.flowId) : [removed];
}

/** Takes a card off the canvas. What it shows stays where it is, a file included, and its place is kept for when it is shown again. */
export function removeCanvasCard(id: string, { undoable = false }: { undoable?: boolean } = {}): void {
  const removed = cards.find((card) => card.id === id);
  if (removed) takeOff(removedTogether(removed), { undoable });
}

function takeOff(removed: readonly CanvasCard[], { undoable = false, returns = false }: { undoable?: boolean; returns?: boolean } = {}): void {
  if (removed.length === 0 || !frameLifecycle().canEdit()) return;
  const before = cards;
  const removedIds = new Set(removed.map((card) => card.id));
  if (!undoable) removedIds.forEach((id) => discardCanvasHistory(id));
  rememberPlace(removed, returns);
  cards = cards.filter((card) => !removedIds.has(card.id));
  selectFallbackAfterRemoval(removedIds);
  if (undoable) recordRemoval(before, removed[0]!, removedIds);
  notify();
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
  // The address follows the open frame where it can, so an address that is not new is a reload.
  if (options.preserveIterationFocus && active && !isAppCard(active)
    && (shows(active) || (active.content.kind === "component" && getPageCards(MAIN_PAGE).some(shows)))) {
    moveTo(active.id);
    notify();
    return active;
  }
  if (options.replaceActiveCard && active && isAppCard(active)) {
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
  const appCards = cards.filter(isAppCard);
  const focused = appCards.find((card) => card.id === focusedCardId);
  const focusedUrl = focused?.content.kind === "route" ? normalizeUrl(focused.content.url) : null;
  const existing = focused && focusedUrl
    && normalizedUrlKey(focusedUrl) === normalizedUrlKey(normalized)
    ? focused
    : appCards.find((card) => contentSourceUrl(card.content) === targetHref) ?? findCardByNormalizedUrl(normalized);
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

  returnToCanvas();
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

/** Shows a component in the one frame that all of them use. */
export function showComponent(componentId: string, name: string): CanvasCard {
  const shown = getPageCards(COMPONENTS_PAGE)[0];
  const { width, height } = visibleViewport();
  const card: CanvasCard = {
    id: shown?.id ?? `card-${++cardIdCounter}`,
    content: { kind: "component", componentId, name },
    title: name,
    x: 0,
    y: 0,
    width: Math.max(200, width),
    height: Math.max(150, height),
  };
  cards = shown ? cards.map((candidate) => candidate === shown ? card : candidate) : [...cards, card];
  moveTo(card.id);
  notify();
  return card;
}

/** The component that is open, if one is. */
export function getOpenComponent(): string | null {
  const content = getPageCards(COMPONENTS_PAGE)[0]?.content;
  return activePage === COMPONENTS_PAGE && content?.kind === "component" ? content.componentId : null;
}

export function useOpenComponent(): string | null {
  return useSyncExternalStore(subscribe, getOpenComponent, getOpenComponent);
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

/** Puts a live copy beside its source, or where a drag holds it: then it is as large as the source and moves nothing out of the way. */
export function duplicateCard(sourceId: string, dragged?: { x: number; y: number }): CanvasCard | null {
  const before = cards;
  const source = cards.find((c) => c.id === sourceId);
  if (!source || source.content.kind !== "route") return null;
  const lastSize = lastUsedCardSize ?? { width: source.width, height: source.height };
  const size = dragged ? { width: source.width, height: source.height } : { width: openingWidth(lastSize.width), height: lastSize.height };
  // A copy of a flow state is a plain page of the app, so it goes with the app.
  const beside = !dragged && !source.content.flowState;
  const position = dragged ?? (beside ? { x: source.x + source.width + CARD_GAP, y: source.y } : nextAppPosition(size.height));
  const card: CanvasCard = {
    id: `card-${++cardIdCounter}`,
    content: { kind: "route", url: source.content.url },
    entrance: "linked",
    ...(dragged ? { animateEntrance: false } : {}),
    title: source.title,
    ...position,
    width: size.width,
    height: size.height,
  };
  const index = cards.indexOf(source);
  cards = [...cards.slice(0, index + 1), card, ...cards.slice(index + 1)];
  if (beside) {
    const pushed = new Map(pushOverlappingCards(getPageCards(MAIN_PAGE), new Set([source.id, card.id]), CARD_GAP).map((item) => [item.id, item]));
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

const DESIGN_ROW_MS = 120_000;
let designRow: { readonly cardId: string; readonly at: number } | null = null;

/** Designs that are put on the canvas one after another make a row under everything else. */
function nextDesignPosition(height: number): { x: number; y: number } {
  const last = designRow && Date.now() - designRow.at < DESIGN_ROW_MS && cards.find((card) => card.id === designRow!.cardId);
  return last ? { x: rowEnd(getPageCards(MAIN_PAGE), last.y, height, CARD_GAP), y: last.y } : underEverything();
}

/** Puts designs on the canvas where they were before, or else in a row. */
export function placeDesigns(artifacts: readonly HtmlArtifactMetadata[], { undoable = true }: { undoable?: boolean } = {}): CanvasCard[] {
  const before = cards;
  const placed: CanvasCard[] = [];
  for (const artifact of artifacts) {
    if (findCardByArtifactId(artifact.id)) continue;
    const size = { width: Math.max(320, Math.round(artifact.viewport.width)), height: Math.max(240, Math.round(artifact.viewport.height)) };
    const kept = designPlace(artifact.id);
    const place = kept && areFree([kept]) ? kept : null;
    const card: CanvasCard = {
      id: `card-${++cardIdCounter}`,
      content: { kind: "iteration", artifactId: artifact.id, sourceUrl: artifactSourceUrl(artifact.sourceUrl, window.location.origin) },
      title: artifact.title || null,
      ...(place ?? { ...nextDesignPosition(size.height), ...size }),
      entrance: "iteration",
      animateEntrance: false,
    };
    if (!place) designRow = { cardId: card.id, at: Date.now() };
    cards = [...cards, card];
    placed.push(card);
  }
  if (placed.length === 0) return placed;
  if (undoable) recordCreation(before, placed);
  notify();
  return placed;
}

/** Brings the canvas in line with the designs on disk: one whose file is gone goes with it, and comes back with it too. */
export function syncDesigns(artifacts: readonly HtmlArtifactMetadata[], gone: ReadonlySet<string>): void {
  batchCanvasChanges(() => {
    for (const card of cards) if (gone.has(iterationId(card.content) ?? "")) takeOff([card], { returns: true });
    placeDesigns(artifacts.filter((artifact) => placeOf(designFile(artifact.id))?.returns), { undoable: false });
  });
}

/** Places an unlinked copy of a card, under it unless there is a position. */
export function addCanvasIteration(
  sourceId: string,
  artifactId: string,
  { title, position, animateEntrance = true }: { readonly title?: string; readonly position?: { x: number; y: number } | undefined; readonly animateEntrance?: boolean } = {},
): CanvasCard | null {
  const before = cards;
  const source = cards.find((card) => card.id === sourceId);
  if (!source || source.content.kind === "component") return null;
  const { width, height } = source;
  const iteration: CanvasCard = {
    id: `card-${++cardIdCounter}`, content: { kind: "iteration", sourceUrl: contentSourceUrl(source.content), artifactId }, title: title ?? getCanvasCardLabel(source),
    width, height, ...(position ?? iterationPosition(getPageCards(MAIN_PAGE), source, CARD_GAP)), entrance: "iteration", animateEntrance,
  };
  cards = [...cards, iteration];
  recordCreation(before, [iteration], () => frameLifecycle().release(iteration.content, cards.map((card) => card.content)));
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
  return cards.filter(isAppCard).find((c) => {
    const n = normalizeUrl(contentSourceUrl(c.content));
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
  restoredCanvasView: CanvasView | null = null,
): void {
  cards = newCards;
  designRow = null;
  focusedCardId = newCards.some((card) => card.id === restoredFocusedCardId)
    ? restoredFocusedCardId
    : null;
  const focused = newCards.find((card) => card.id === focusedCardId);
  activePage = focused ? cardPage(focused) : MAIN_PAGE;
  canvasView = activePage === COMPONENTS_PAGE ? restoredCanvasView : null;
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

export const UNTITLED_DESIGN = "Untitled";

function frameRoute(card: CanvasCard): { key: string; label: string } {
  const sourceUrl = contentSourceUrl(card.content);
  const normalized = normalizeUrl(sourceUrl);
  if (!normalized) return { key: sourceUrl, label: sourceUrl };
  return {
    key: `${normalized.origin}${normalized.pathname}`,
    label: normalized.pathname,
  };
}

export function getCanvasCardLabel(card: CanvasCard): string {
  if (card.content.kind === "component") return card.content.name;
  // As its file is called.
  if (card.content.kind === "iteration") return card.title || UNTITLED_DESIGN;
  const flowState = flowStateOf(card.content);
  if (flowState) return flowState.tag ? `${flowState.label} · ${flowState.tag}` : flowState.label;
  const route = frameRoute(card);
  const copies = cards.filter((candidate) => isAppCard(candidate) && frameRoute(candidate).key === route.key);
  const number = copies.findIndex((candidate) => candidate.id === card.id) + 1;
  return number > 1 ? `${route.label} · Copy ${number}` : route.label;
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
  return cards.filter((card) => flowStateOf(card.content)?.flowId === flowId);
}

function flowStateCard(flow: FlowDefinition, state: FlowState, place: FrameGeometry): CanvasCard {
  const flowState = flowStateBinding(flow, state);
  return {
    id: `card-${++cardIdCounter}`,
    content: { kind: "route", url: flowRouteUrl(flowState), flowState },
    title: state.label,
    x: place.x,
    y: place.y,
    width: place.width,
    height: place.height,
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

/** Puts the states of a flow on the canvas where they were before, or else under everything. */
function placeFlow(flow: FlowDefinition, { undoable = true }: { undoable?: boolean } = {}): void {
  const before = cards;
  const size = flow.viewport ?? FLOW_DEFAULT_VIEWPORT;
  const grid = flowGrid(flow);
  const from = (left: number, top: number): FrameGeometry[] => flow.states.map((state) => {
    const { column, row } = grid.get(state.id) ?? { column: 0, row: 0 };
    return { x: left + column * (size.width + FLOW_FRAME_GAP), y: top + row * (size.height + FLOW_ROW_GAP), width: size.width, height: size.height };
  });
  const kept = placeOf(flowFile(flow.id))?.frames ?? {};
  const asLeft = flow.states.flatMap((state) => kept[state.id] ?? []);
  const under = underEverything();
  // One that has other states now starts over, in the same corner.
  const places = [
    ...(asLeft.length === flow.states.length ? [asLeft] : []),
    ...(asLeft.length > 0 ? [from(Math.min(...asLeft.map((frame) => frame.x)), Math.min(...asLeft.map((frame) => frame.y)))] : []),
  ].find(areFree) ?? from(under.x, under.y);
  const until = Date.now() + FLOW_ENTRANCE_MS;
  const created = flow.states.map((state, index) => {
    const card = flowStateCard(flow, state, places[index]!);
    enteringCards.set(card.id, { column: grid.get(state.id)?.column ?? 0, until });
    return card;
  });
  cards = [...cards, ...created];
  if (undoable) recordCreation(before, created);
  notify();
}

/** Shows a flow on the canvas and goes to it, or to one of its states. */
export function openFlowCards(flow: FlowDefinition, focusStateId?: string): void {
  batchCanvasChanges(() => {
    if (getFlowCards(flow.id).length === 0) placeFlow(flow);
    const shown = getFlowCards(flow.id);
    const state = shown.find((card) => flowStateOf(card.content)?.stateId === focusStateId);
    const target = state ?? shown[0];
    if (!target) return;
    moveTo(target.id);
    setCanvasPresentation("canvas");
    notify();
    const bounds = boundsOf(state ? [state] : shown);
    placeBoardCamera((state ? fitCamera(bounds, visibleViewport(), FIT_ALL_PADDING) : fitFlowCamera(bounds, visibleViewport())) ?? getBoardCamera());
  });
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
 * Brings the canvas in line with the project's flow files. `complete` says that every file was read, so that a flow that
 * is not listed has no file, such as after changing branch. It goes, and comes back with its file.
 */
export function syncFlowCards(flows: readonly FlowDefinition[], { complete = true }: { complete?: boolean } = {}): void {
  batchCanvasChanges(() => {
    if (complete) {
      const gone = cards.filter((card) => {
        const flow = flowStateOf(card.content);
        return !!flow && !flows.some((candidate) => candidate.id === flow.flowId);
      });
      takeOff(gone, { returns: true });
    }
    // Before the states that are gone go, so that a flow whose states were all renamed stays where it is.
    for (const flow of flows) {
      const shown = getFlowCards(flow.id);
      if (shown.length === 0) {
        if (placeOf(flowFile(flow.id))?.returns) placeFlow(flow, { undoable: false });
        continue;
      }
      const seen = new Set(shown.map((card) => flowStateOf(card.content)?.stateId));
      const { y, width, height } = shown[0]!;
      let x = Math.max(...shown.map((card) => card.x + card.width)) + FLOW_FRAME_GAP;
      for (const state of flow.states.filter((candidate) => !seen.has(candidate.id))) {
        cards = [...cards, flowStateCard(flow, state, { x, y, width, height })];
        x += width + FLOW_FRAME_GAP;
        notify();
      }
    }
    for (const card of cards) {
      const current = flowStateOf(card.content);
      if (!current) continue;
      const flow = flows.find((candidate) => candidate.id === current.flowId);
      const state = flow?.states.find((candidate) => candidate.id === current.stateId);
      if (!flow) continue;
      if (!state) {
        takeOff([card]);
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
