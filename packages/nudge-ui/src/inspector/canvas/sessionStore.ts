import { inspectorStorage } from "../runtime/inspectorStorage.ts";
import { isFrameContent, type FrameContent } from "./frameContent.ts";
import { clearComments, removeComments, restoreComments } from "../comments/store.ts";
import { documentTarget, targetFromKey } from "../drafts/model.ts";
import { cardPage, designPage, MAIN_PAGE, type PageId } from "./canvasPages.ts";
import {
  CARD_GAP,
  getActivePage,
  getCanvasCards,
  getPageViews,
  getFocusedCardId,
  getSelectedCardId,
  hydrateCanvasStore,
  removeCanvasCard,
  type PageView,
} from "./canvasStore.ts";
import {
  getCanvasPresentation,
  type CanvasPresentation,
  getBoardCamera,
  resetFitAllFlag,
  setBoardCamera,
  type CanvasCamera,
} from "./viewStore.ts";
import { removeManagedSheet } from "../projection/managedStylesheet.ts";
import { setSelectedElement } from "../selection/selectionStore.ts";
import { canWriteWorkspace } from "./workspaceLease.ts";
import {
  resetStructuralDeleteProjection,
} from "../projection/structuralProjection.ts";
import { projectToAllReadyCards } from "./projection.ts";
import { getNudgeUiRuntimeConfig } from "../runtime/runtimeConfig.ts";
import {
  clearClipboardHandoff,
  getClipboardHandoffSnapshot,
  hydrateClipboardHandoff,
  isClipboardHandoffSnapshot,
  type ClipboardHandoffSnapshot,
} from "../prompt/clipboardHandoff.ts";
import {
  activateDraftForCard,
  canEditDraft,
  clearActiveDraft,
  clearDrafts,
  discardActiveDraft,
  getActiveDraftChanges,
  isDraftLocked,
  persistDrafts,
} from "../drafts/store.ts";
import { getKnownArtifactIds, hydrateKnownArtifactIds } from "../iterations/arrivals.ts";
import { isHtmlArtifactId } from "../../transport/artifacts.ts";

const SCHEMA_VERSION = 18;
/** Had every card on one canvas. It is read once and left as it is. */
const ONE_CANVAS_VERSION = 17;
const STORAGE_PREFIX = "nudge-ui";

function projectId(): string {
  return getNudgeUiRuntimeConfig().projectId;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isSameOriginUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    return new URL(value).origin === window.location.origin;
  } catch {
    return false;
  }
}

function storageKey(projectId: string, version: number = SCHEMA_VERSION): string {
  return `${STORAGE_PREFIX}:${projectId}:v${version}`;
}

export interface SerializableCard {
  id: string;
  content: FrameContent;
  title: string | null;
  page?: PageId;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DurableSession {
  schemaVersion: typeof SCHEMA_VERSION;
  projectId: string;
  presentation: CanvasPresentation;
  cards: SerializableCard[];
  camera: { x: number; y: number; zoom: number };
  focusedCardId?: string | null;
  clipboardHandoff: ClipboardHandoffSnapshot | null;
  knownArtifactIds?: string[];
  pageViews?: Record<PageId, PageView>;
}

export interface HydrationResult {
  restored: boolean;
}

function buildSession(): DurableSession {
  const cards = getCanvasCards();
  const camera = getBoardCamera();

  return {
    schemaVersion: SCHEMA_VERSION,
    projectId: projectId(),
    presentation: getCanvasPresentation(),
    cards: cards.map((c) => ({
      id: c.id,
      content: c.content.kind === "route"
        ? {
          kind: "route",
          url: c.content.url,
          ...(c.content.flowState ? { flowState: c.content.flowState } : {}),
        }
        : { ...c.content },
      title: c.title,
      ...(c.page ? { page: c.page } : {}),
      x: c.x,
      y: c.y,
      width: c.width,
      height: c.height,
    })),
    camera: { x: camera.x, y: camera.y, zoom: camera.zoom },
    focusedCardId: getFocusedCardId(),
    clipboardHandoff: getClipboardHandoffSnapshot(),
    ...knownArtifacts(),
    pageViews: Object.fromEntries([...getPageViews()].filter(([page]) => page !== getActivePage() && cards.some((card) => cardPage(card) === page))),
  };
}

function knownArtifacts(): Pick<DurableSession, "knownArtifactIds"> {
  const ids = getKnownArtifactIds();
  return ids ? { knownArtifactIds: [...ids] } : {};
}

/** Added after the v17 schema, so a session saved without it, or with a value that does not read, keeps its frames. */
function readKnownArtifactIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every(isHtmlArtifactId)) return null;
  return value;
}

/** A view that does not read only means that its page opens to fit. */
function readPageViews(value: unknown): Map<PageId, PageView> {
  const views = new Map<PageId, PageView>();
  if (!value || typeof value !== "object") return views;
  for (const [page, view] of Object.entries(value as Record<string, Partial<PageView> | null>)) {
    const camera = view?.camera;
    if (!camera || !isFiniteNumber(camera.x) || !isFiniteNumber(camera.y) || !isFiniteNumber(camera.zoom) || camera.zoom <= 0) continue;
    if (view.presentation !== "focus" && view.presentation !== "canvas") continue;
    views.set(page, { camera, presentation: view.presentation, cardId: typeof view.cardId === "string" ? view.cardId : null });
  }
  return views;
}

/** Gives every design of a one-canvas session its page, together with the page of the app it was made from. */
function splitIntoPages(cards: readonly SerializableCard[]): SerializableCard[] {
  return cards.flatMap((card) => {
    if (card.content.kind !== "iteration") return [card];
    const page = designPage(card.content.artifactId);
    const source: SerializableCard = {
      ...card,
      id: `${card.id}-source`,
      content: { kind: "route", url: card.content.sourceUrl },
      title: null,
      page,
      x: card.x - card.width - CARD_GAP,
    };
    return [source, { ...card, page }];
  });
}

export function serializeSession(): DurableSession {
  return buildSession();
}

export function persistSession(): boolean {
  if (!canWriteWorkspace()) return false;
  return persistSessionUnchecked();
}

function persistSessionUnchecked(): boolean {
  if (!projectId()) return false;
  try {
    persistDrafts();
    const session = buildSession();
    inspectorStorage()?.setItem(storageKey(projectId()), JSON.stringify(session));
    return true;
  } catch {
    return false;
  }
}

export function hydrateSession(): HydrationResult {
  hydrateKnownArtifactIds(null);
  if (!projectId()) return { restored: false };

  let raw: string | null = null;
  try {
    raw = inspectorStorage()?.getItem(storageKey(projectId()))
      ?? inspectorStorage()?.getItem(storageKey(projectId(), ONE_CANVAS_VERSION)) ?? null;
  } catch {
    return { restored: false };
  }

  if (!raw) return { restored: false };

  let session: unknown;
  try {
    session = JSON.parse(raw);
  } catch {
    safeDiscard();
    return { restored: false };
  }

  if (!session || typeof session !== "object") {
    safeDiscard();
    return { restored: false };
  }

  const s = session as Record<string, unknown>;

  const oneCanvas = s.schemaVersion === ONE_CANVAS_VERSION;
  if (!oneCanvas && s.schemaVersion !== SCHEMA_VERSION) {
    safeDiscard();
    return { restored: false };
  }

  if (typeof s.projectId !== "string" || s.projectId !== projectId()) {
    safeDiscard();
    return { restored: false };
  }

  const cards = Array.isArray(s.cards) ? (s.cards as unknown[]) : null;
  if (!cards) {
    safeDiscard();
    return { restored: false };
  }

  const serializableCards: SerializableCard[] = [];
  const droppedIds = new Set<string>();
  for (const card of cards) {
    const candidate = card as Record<string, unknown>;
    // Components had frames among those of the app, and later one for each folder. Now there is one for all of them.
    if ((candidate?.content as Partial<FrameContent> | undefined)?.kind === "component"
      && (oneCanvas || !isFrameContent(candidate.content, window.location.origin))) {
      if (typeof candidate.id === "string") droppedIds.add(candidate.id);
      continue;
    }
    if (
      !card || typeof card !== "object" ||
      typeof candidate.id !== "string" ||
      !isFrameContent(candidate.content, window.location.origin) ||
      !isFiniteNumber(candidate.x) ||
      !isFiniteNumber(candidate.y) ||
      !isFiniteNumber(candidate.width) ||
      !isFiniteNumber(candidate.height) ||
      candidate.width <= 0 ||
      candidate.height <= 0
    ) {
      safeDiscard();
      return { restored: false };
    }
    const c = card as Record<string, unknown>;
    serializableCards.push({
      id: c.id as string,
      content: c.content as FrameContent,
      title: typeof c.title === "string" ? c.title as string : null,
      ...(typeof c.page === "string" && c.page ? { page: c.page } : {}),
      x: c.x as number,
      y: c.y as number,
      width: c.width as number,
      height: c.height as number,
    });
  }

  if (new Set(serializableCards.map((card) => card.id)).size !== serializableCards.length) {
    safeDiscard();
    return { restored: false };
  }

  const cardsById = new Map(serializableCards.map((card) => [card.id, card]));

  const cameraRaw = s.camera;
  if (
    !cameraRaw || typeof cameraRaw !== "object" ||
    !isFiniteNumber((cameraRaw as Record<string, unknown>).x) ||
    !isFiniteNumber((cameraRaw as Record<string, unknown>).y) ||
    !isFiniteNumber((cameraRaw as Record<string, unknown>).zoom)
  ) {
    safeDiscard();
    return { restored: false };
  }

  const presentation = s.presentation ?? "focus";
  if (presentation !== "focus" && presentation !== "canvas") {
    safeDiscard();
    return { restored: false };
  }
  const clipboardHandoff = s.clipboardHandoff;
  if (!isClipboardHandoffSnapshot(clipboardHandoff)) {
    safeDiscard();
    return { restored: false };
  }

  const camera: CanvasCamera = {
    x: (cameraRaw as Record<string, unknown>).x as number,
    y: (cameraRaw as Record<string, unknown>).y as number,
    zoom: (cameraRaw as Record<string, unknown>).zoom as number,
  };
  const focusWasDropped = typeof s.focusedCardId === "string" && droppedIds.has(s.focusedCardId);
  const focusedCardId = s.focusedCardId === undefined || s.focusedCardId === null || focusWasDropped
    || (oneCanvas && !(typeof s.focusedCardId === "string" && cardsById.has(s.focusedCardId)))
    ? null
    : typeof s.focusedCardId === "string" && cardsById.has(s.focusedCardId)
      ? s.focusedCardId
      : undefined;
  if (focusedCardId === undefined) {
    safeDiscard();
    return { restored: false };
  }

  const pageViews = readPageViews(s.pageViews);
  const appView = focusWasDropped && !oneCanvas ? pageViews.get(MAIN_PAGE) : undefined;
  hydrateCanvasStore(
    oneCanvas ? splitIntoPages(serializableCards) : serializableCards,
    appView?.camera ?? camera,
    appView?.cardId ?? focusedCardId,
    appView?.presentation ?? presentation,
    pageViews,
  );
  // The board had all of the pages on it, so its camera may look at a place where there is nothing now.
  if (oneCanvas && presentation === "canvas") resetFitAllFlag();
  hydrateClipboardHandoff(clipboardHandoff);
  hydrateKnownArtifactIds(readKnownArtifactIds(s.knownArtifactIds));
  return { restored: true };
}

function safeDiscard(): void {
  try {
    inspectorStorage()?.removeItem(storageKey(projectId()));
  } catch {
  }
}

export function clearSelectedFrameChanges(): void {
  if (!canEditDraft()) return;
  const cardId = getSelectedCardId() ?? getFocusedCardId();
  if (cardId) activateDraftForCard(cardId);
  const comments = clearComments(targetFromKey(getActiveDraftChanges().draftId) ?? documentTarget(window.location.href));
  discardActiveDraft(comments.length > 0
    ? { undo: () => restoreComments(comments), redo: () => removeComments(comments) }
    : undefined);
  setSelectedElement(null);
  projectToAllReadyCards();
  scheduleAutoSave();
}

export function clearSession(): void {
  if (isDraftLocked()) return;
  if (!canWriteWorkspace()) return;
  try {
    inspectorStorage()?.removeItem(storageKey(projectId()));
    inspectorStorage()?.removeItem(storageKey(projectId(), ONE_CANVAS_VERSION));
  } catch {
  }

  clearComments();
  clearActiveDraft();
  clearClipboardHandoff();
  clearDrafts();
  resetStructuralDeleteProjection();
  removeManagedSheet();
  setSelectedElement(null);

  for (const card of getCanvasCards()) {
    removeCanvasCard(card.id);
  }
  setBoardCamera({ x: 0, y: 0, zoom: 1 });

  autoSaveDirty = false;
  if (autosaveTimer !== null) {
    clearTimeout(autosaveTimer);
    autosaveTimer = null;
  }
}

let autoSaveEnabled = false;
let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
let autoSaveDirty = false;
const AUTOSAVE_DEBOUNCE_MS = 500;

export function enableAutoSave(): void {
  if (autoSaveEnabled) return;
  autoSaveEnabled = true;
  window.addEventListener("beforeunload", flushAutoSave);
}

export function scheduleAutoSave(): void {
  if (!autoSaveEnabled) return;
  autoSaveDirty = true;
  if (autosaveTimer !== null) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    autosaveTimer = null;
    if (!autoSaveDirty) return;
    if (persistSession()) autoSaveDirty = false;
  }, AUTOSAVE_DEBOUNCE_MS);
}

export function flushAutoSave(): void {
  if (autosaveTimer !== null) {
    clearTimeout(autosaveTimer);
    autosaveTimer = null;
  }
  if (!autoSaveDirty) return;
  if (persistSession()) autoSaveDirty = false;
}

let restoreCount = 0;

export function getRestoreCount(): number {
  return restoreCount;
}

export function setRestoreCount(count: number): void {
  restoreCount = count;
}

export function clearRestoreCount(): void {
  restoreCount = 0;
}

export function resetAutoSave(): void {
  autoSaveEnabled = false;
  autoSaveDirty = false;
  if (autosaveTimer !== null) {
    clearTimeout(autosaveTimer);
    autosaveTimer = null;
  }
  window.removeEventListener("beforeunload", flushAutoSave);
}

export { storageKey, SCHEMA_VERSION };
