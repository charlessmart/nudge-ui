import { contentSourceUrl } from "./frameContent.ts";
import { designPage, MAIN_PAGE } from "./canvasPages.ts";
// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { isDeletePreview } from "../projection/deletePreview.ts";
import {
  persistSession,
  hydrateSession,
  clearSession,
  clearSelectedFrameChanges,
  serializeSession,
  storageKey,
  SCHEMA_VERSION,
  enableAutoSave,
  scheduleAutoSave,
  getRestoreCount,
  setRestoreCount,
  clearRestoreCount,
  resetAutoSave,
} from "./sessionStore.ts";
import { clearActiveDraft, getChangesList, appendChange } from "../drafts/store.ts";
import type { ElementChangeRecord } from "../changes/types.ts";
import {
  getCanvasCards,
  addCanvasCard,
  addCanvasIteration,
  getActivePage,
  getPageCards,
  openPage,
  showComponent,
  duplicateCard,
  activateIframeWorkspace,
  hydrateCanvasStore,
  removeCanvasCard as removeCanvasCardStore,
  focusCard,
  getFocusedCardId,
  resizeCard,
  revealCanvasCard,
  selectCard,
  getSelectedCardId,
} from "./canvasStore.ts";
import {
  getBoardCamera,
  setCanvasPresentation,
  getCanvasPresentation,
  setBoardCamera,
} from "./viewStore.ts";
import { activateDraftForCard, getDraftContentsForCard, loadDrafts, redo, resetDrafts, undo } from "../drafts/store.ts";
import { getComments, removeComment, saveComment, type ElementComment } from "../comments/store.ts";
import { captureRenderedInstance } from "../projection/renderedInstance.ts";
import { nudgeUiProjectId } from "virtual:design-tokens";
import {
  createStructuralDelete,
  applyStructuralProjection,
  getStructuralChanges,
  resetStructuralDeleteProjection,
} from "../projection/structuralProjection.ts";
import { configureNudgeUiRuntime, getNudgeUiRuntimeConfig } from "../runtime/runtimeConfig.ts";
import { getKnownArtifactIds, hydrateKnownArtifactIds, resetArtifactArrivals } from "../iterations/arrivals.ts";
import {
  clearClipboardHandoff,
  getClipboardHandoffSnapshot,
  recordClipboardHandoff,
  getClipboardHandoffRecords,
  hydrateClipboardHandoff,
} from "../prompt/clipboardHandoff.ts";
import { handoffChangeFingerprint } from "../prompt/handoffVerification.ts";
import { changeKey } from "../changes/model.ts";

function localUrl(path: string): string {
  return new URL(path, window.location.href).href;
}
import type { TokenEntry } from "../../css/model/index.ts";

const COLOR_A: TokenEntry = { name: "--color-a", value: "#aaaaaa", source: "styles.css:1" };
const COLOR_B: TokenEntry = { name: "--color-b", value: "#bbbbbb", source: "styles.css:2" };

function makeElementChange(
  overrides: Partial<ElementChangeRecord> = {},
): ElementChangeRecord {
  return {
    cid: "Button",
    file: "src/Button.tsx",
    line: 1,
    selector: '[data-cid="Button"][data-src*="src/Button.tsx:1"]',
    property: "background",
    oldToken: COLOR_A,
    newToken: COLOR_B,
    source: { file: "src/Button.tsx", line: 1, component: "Button" },
    ...overrides,
  };
}

function resetAllState(): void {
  resetDrafts();
  localStorage.removeItem(`nudge-ui-drafts:${nudgeUiProjectId}:v2`);
  clearActiveDraft();
  clearClipboardHandoff();
  resetStructuralDeleteProjection();
  document.body.replaceChildren();
  for (const card of getCanvasCards()) {
    removeCanvasCardStore(card.id);
  }
  setBoardCamera({ x: 0, y: 0, zoom: 1 });
  try {
    localStorage.removeItem(storageKey(nudgeUiProjectId));
    localStorage.removeItem(`nudge-ui:${nudgeUiProjectId}:v3`);
    localStorage.removeItem(`nudge-ui:${nudgeUiProjectId}:v${SCHEMA_VERSION - 1}`);
  } catch {}
  clearRestoreCount();
  resetAutoSave();
}

describe("sessionStore persistence", () => {
  beforeEach(resetAllState);
  afterEach(resetAllState);

  it("restores linked views as independent frames in their recorded order", () => {
    const original = addCanvasCard(localUrl("/first"));
    const copy = duplicateCard(original.id)!;
    persistSession();
    hydrateCanvasStore([], { x: 0, y: 0, zoom: 1 });
    expect(hydrateSession().restored).toBe(true);
    const restored = getCanvasCards();
    expect(restored.map((card) => card.id)).toEqual([original.id, copy.id]);
    expect(restored[1]!.x).toBeGreaterThan(restored[0]!.x + restored[0]!.width);
  });

  it("restores legacy linked layouts without retaining movement groups", () => {
    const original = addCanvasCard(localUrl("/first"));
    const copy = duplicateCard(original.id)!;
    persistSession();
    const session = JSON.parse(localStorage.getItem(storageKey(nudgeUiProjectId))!);
    session.groups = [{ id: "old-breakpoints", kind: "linked" }];
    for (const card of session.cards) card.groupId = "old-breakpoints";
    session.cards[1].x = 850;
    session.cards[1].y = 650;
    localStorage.setItem(storageKey(nudgeUiProjectId), JSON.stringify(session));
    hydrateCanvasStore([], { x: 0, y: 0, zoom: 1 });

    expect(hydrateSession().restored).toBe(true);
    expect(getCanvasCards()).toMatchObject([
      { id: original.id, x: original.x, y: original.y },
      { id: copy.id, x: 850, y: 650 },
    ]);
  });

  it("restores a session whose frames were saved with a separate edit URL", () => {
    const card = activateIframeWorkspace(window.location.href, { width: 800, height: 600 });
    persistSession();
    const session = JSON.parse(localStorage.getItem(storageKey(nudgeUiProjectId))!);
    session.cards[0].content.editUrl = session.cards[0].content.url;
    localStorage.setItem(storageKey(nudgeUiProjectId), JSON.stringify(session));
    hydrateCanvasStore([], { x: 0, y: 0, zoom: 1 });

    expect(hydrateSession().restored).toBe(true);
    expect(getCanvasCards()).toMatchObject([{ id: card!.id }]);
    persistSession();
    expect(localStorage.getItem(storageKey(nudgeUiProjectId))).not.toContain("editUrl");
  });

  it("still recognises copied edits from when each page had its own draft", () => {
    appendChange(makeElementChange());
    const [change] = getChangesList();
    const legacy = (route: string) => ({
      owner: { draftId: `application:${route}`, draftRevision: 1, target: { kind: "application" as const, route }, frameIds: [] },
      changes: [{ key: changeKey(change!), fingerprint: handoffChangeFingerprint(change!) }],
      structuralChanges: [],
    });
    hydrateClipboardHandoff({ drafts: [legacy(`${location.origin}/a`), legacy(`${location.origin}/b`)] });
    expect(getClipboardHandoffRecords("application").changes).toEqual([change]);
  });

  it("persists geometry and handoff metadata without duplicating draft intent", () => {
    appendChange(makeElementChange());
    persistSession();
    const parsed = JSON.parse(localStorage.getItem(storageKey(nudgeUiProjectId))!);
    expect(parsed.schemaVersion).toBe(SCHEMA_VERSION);
    expect(parsed.changes).toBeUndefined();
    expect(parsed.structuralChanges).toBeUndefined();
    expect(getChangesList()).toHaveLength(1);
  });

  it("persists the latest copied-prompt checkpoint with the durable session", () => {
    appendChange(makeElementChange());
    recordClipboardHandoff(getChangesList());
    persistSession();

    clearClipboardHandoff();
    clearActiveDraft();
    expect(hydrateSession()).toMatchObject({ restored: true });

    expect(getClipboardHandoffSnapshot()).toMatchObject({
      drafts: [{ owner: { target: { kind: "application" } }, changes: [{ key: expect.any(String), fingerprint: expect.any(String) }], structuralChanges: [] }],
    });
  });

  it("namespaces persistence with the configured standalone project identity", () => {
    const previousConfig = getNudgeUiRuntimeConfig();
    const standaloneProjectId = "static-html:standalone-fixture";
    try {
      configureNudgeUiRuntime({
        ...previousConfig,
        projectId: standaloneProjectId,
        host: "static-html",
        framework: "HTML",
        capabilities: { componentSemantics: false },
      });
      appendChange(makeElementChange());

      persistSession();

      expect(localStorage.getItem(storageKey(standaloneProjectId))).toContain(
        `"projectId":"${standaloneProjectId}"`,
      );
      expect(localStorage.getItem(storageKey(nudgeUiProjectId))).toBeNull();
    } finally {
      localStorage.removeItem(storageKey(standaloneProjectId));
      configureNudgeUiRuntime(previousConfig);
    }
  });

  it("namespaces persistence with the configured nextjs project identity", () => {
    const previousConfig = getNudgeUiRuntimeConfig();
    const nextProjectId = "nextjs:9f2ab4c1";
    try {
      configureNudgeUiRuntime({
        ...previousConfig,
        projectId: nextProjectId,
        host: "nextjs-react",
        framework: "React",
        capabilities: { componentSemantics: false },
      });
      appendChange(makeElementChange());

      persistSession();

      expect(localStorage.getItem(storageKey(nextProjectId))).toContain(
        `"projectId":"${nextProjectId}"`,
      );
      expect(localStorage.getItem(storageKey(nudgeUiProjectId))).toBeNull();
    } finally {
      localStorage.removeItem(storageKey(nextProjectId));
      configureNudgeUiRuntime(previousConfig);
    }
  });









  it("serializes card and camera state", () => {
    const card = addCanvasCard(localUrl("/about"), "About");
    resizeCard(card.id, 731, 509, { x: 24, y: 36 });
    focusCard(card.id);
    setBoardCamera({ x: 100, y: 200, zoom: 2 });
    persistSession();

    const raw = localStorage.getItem(storageKey(nudgeUiProjectId));
    const parsed = JSON.parse(raw!);
    expect(parsed.cards).toHaveLength(1);
    expect(parsed.cards[0].content.url).toBe(localUrl("/about"));
    expect(parsed.cards[0].title).toBe("About");
    expect(parsed.cards[0]).toMatchObject({ x: 24, y: 36, width: 731, height: 509 });
    expect(parsed.camera.x).toBe(100);
    expect(parsed.camera.y).toBe(200);
    expect(parsed.camera.zoom).toBe(2);
    expect(parsed.focusedCardId).toBe(card.id);
  });

});

describe("sessionStore hydration", () => {
  beforeEach(resetAllState);
  afterEach(resetAllState);

  it("restores the focused iteration from drafts after hydrating layout", () => {
    const original = addCanvasCard(localUrl("/first"));
    const artifactId = "550e8400-e29b-41d4-a716-446655440000";
    const iteration = addCanvasIteration(original.id, artifactId)!;
    loadDrafts(nudgeUiProjectId);
    activateDraftForCard(original.id);
    appendChange(makeElementChange({ rawValue: "red" }));
    activateDraftForCard(iteration.id);
    appendChange(makeElementChange({ rawValue: "blue" }));
    focusCard(iteration.id);
    persistSession();
    resetDrafts();
    clearActiveDraft();
    hydrateCanvasStore([], { x: 0, y: 0, zoom: 1 });

    expect(hydrateSession()).toEqual({ restored: true });
    expect(getChangesList()).toEqual([]);
    loadDrafts(nudgeUiProjectId);
    activateDraftForCard(getFocusedCardId()!);

    expect(getChangesList()).toMatchObject([{ rawValue: "blue" }]);
    expect(getDraftContentsForCard(original.id)?.changes).toMatchObject([{ rawValue: "red" }]);
  });

  it("restores the component's frame, the open page, and how the other pages were left", () => {
    const app = addCanvasCard(localUrl("/first"));
    selectCard(app.id);
    setCanvasPresentation("canvas");
    setBoardCamera({ x: 7, y: 8, zoom: 0.5 });
    showComponent("src/Button#Button", "Button");
    openPage(MAIN_PAGE);
    const iteration = addCanvasIteration(app.id, "pricing-00000001")!;
    selectCard(iteration.id);
    persistSession();
    const cards = getCanvasCards().map(({ id, content, page }) => ({ id, content, page }));
    hydrateCanvasStore([], { x: 0, y: 0, zoom: 1 });

    expect(hydrateSession().restored).toBe(true);
    expect(getCanvasCards().map(({ id, content, page }) => ({ id, content, page }))).toEqual(cards);
    expect(getActivePage()).toBe(designPage("pricing-00000001"));
    openPage(MAIN_PAGE);
    expect(getBoardCamera()).toEqual({ x: 7, y: 8, zoom: 0.5 });
  });

  it("opens the app when a session was left on a frame with a folder of components", () => {
    addCanvasCard(localUrl("/first"));
    persistSession();
    const key = storageKey(nudgeUiProjectId);
    const saved = JSON.parse(localStorage.getItem(key)!);
    const folder = { id: "card-9", title: "src", x: 0, y: 0, width: 800, height: 600, content: { kind: "component", groupId: "folder:src", name: "src", members: ["src/Button#Button"] } };
    localStorage.setItem(key, JSON.stringify({ ...saved, cards: [...saved.cards, folder], focusedCardId: "card-9" }));

    expect(hydrateSession().restored).toBe(true);
    expect(getCanvasCards().map(({ content }) => content.kind)).toEqual(["route"]);
    expect(getActivePage()).toBe(MAIN_PAGE);
  });

  it("centres the camera on a page revealed from the navigator", () => {
    setCanvasPresentation("canvas");
    addCanvasCard(localUrl("/first"));
    const second = addCanvasCard(localUrl("/second"));
    revealCanvasCard(second.id);
    const camera = getBoardCamera();

    const centreX = (second.x + second.width / 2) * camera.zoom + camera.x;
    const centreY = (second.y + second.height / 2) * camera.zoom + camera.y;
    expect(getSelectedCardId()).toBe(second.id);
    expect(centreX).toBeCloseTo(window.innerWidth / 2);
    expect(centreY).toBeCloseTo(window.innerHeight / 2);
  });

  it("restores geometry without replacing the current draft's intent", () => {
    persistSession();
    appendChange(makeElementChange({ rawValue: "purple" }));
    expect(hydrateSession()).toEqual({ restored: true });
    expect(getChangesList()).toMatchObject([{ rawValue: "purple" }]);
  });





  it("hydrates canvas mode, cards, and camera", () => {
    const card = addCanvasCard(localUrl("/about"), "About");
    resizeCard(card.id, 731, 509, { x: 24, y: 36 });
    focusCard(card.id);
    setBoardCamera({ x: 50, y: 100, zoom: 1.5 });
    persistSession();

    for (const c of getCanvasCards()) removeCanvasCardStore(c.id);
    setBoardCamera({ x: 0, y: 0, zoom: 1 });

    const result = hydrateSession();
    expect(result.restored).toBe(true);
    expect(getCanvasCards()).toHaveLength(1);
    expect(contentSourceUrl(getCanvasCards()[0]!.content)).toBe(localUrl("/about"));
    expect(getCanvasCards()[0]).toMatchObject({ x: 24, y: 36, width: 731, height: 509 });
    expect(getFocusedCardId()).toBe(card.id);

    const camera = getBoardCamera();
    expect(camera.x).toBe(50);
    expect(camera.y).toBe(100);
    expect(camera.zoom).toBe(1.5);
  });

  it("returns no restoration when no session exists", () => {
    const result = hydrateSession();
    expect(result.restored).toBe(false);
  });

  it("returns no restoration for malformed JSON", () => {
    localStorage.setItem(storageKey(nudgeUiProjectId), "not-valid-json{{");
    const result = hydrateSession();
    expect(result.restored).toBe(false);
    expect(localStorage.getItem(storageKey(nudgeUiProjectId))).toBeNull();
  });

  it.each([SCHEMA_VERSION - 1, SCHEMA_VERSION + 1])("discards unsupported schema version %i", (schemaVersion) => {
    const session = JSON.stringify({
      schemaVersion,
      projectId: nudgeUiProjectId,
      cards: [],
      camera: { x: 0, y: 0, zoom: 1 },
    });
    localStorage.setItem(storageKey(nudgeUiProjectId), session);
    const result = hydrateSession();
    expect(result.restored).toBe(false);
    expect(localStorage.getItem(storageKey(nudgeUiProjectId))).toBeNull();
  });

  it.each(["cards", "camera", "clipboardHandoff"] as const)("discards a current session without %s", (field) => {
    const session = serializeSession() as unknown as Record<string, unknown>;
    delete session[field];
    localStorage.setItem(storageKey(nudgeUiProjectId), JSON.stringify(session));

    expect(hydrateSession()).toEqual({ restored: false });
    expect(localStorage.getItem(storageKey(nudgeUiProjectId))).toBeNull();
  });

  it("gives each design of a one-canvas session its page, and leaves that session as it was", () => {
    const geometry = { title: null, y: 0, width: 800, height: 600 };
    const oneCanvas = JSON.stringify({
      ...serializeSession(),
      schemaVersion: 17,
      cards: [
        { ...geometry, id: "card-1", x: 0, content: { kind: "route", url: localUrl("/first") } },
        { ...geometry, id: "card-2", x: 0, y: 680, content: { kind: "iteration", artifactId: "pricing-00000001", sourceUrl: localUrl("/first") } },
        { ...geometry, id: "card-3", x: -900, content: { kind: "component", componentId: "src/Button.tsx:Button", name: "Button" } },
      ],
      focusedCardId: "card-3",
    });
    const key = storageKey(nudgeUiProjectId, 17);
    localStorage.setItem(key, oneCanvas);

    expect(hydrateSession()).toEqual({ restored: true });
    expect(getPageCards(MAIN_PAGE).map((card) => card.id)).toEqual(["card-1"]);
    expect(getPageCards(designPage("pricing-00000001")).map((card) => card.id)).toEqual(["card-2-source", "card-2"]);
    expect(getCanvasCards()).toHaveLength(3);
    persistSession();
    expect(localStorage.getItem(key)).toBe(oneCanvas);
  });

  it("ignores older versioned keys", () => {
    localStorage.setItem(storageKey(nudgeUiProjectId, 16), JSON.stringify({ ...serializeSession(), schemaVersion: 16 }));
    expect(hydrateSession()).toEqual({ restored: false });
  });

  it("returns no restoration for project ID mismatch", () => {
    const session = JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      projectId: "wrong-project",
      cards: [],
      camera: { x: 0, y: 0, zoom: 1 },
    });
    localStorage.setItem(storageKey(nudgeUiProjectId), session);
    const result = hydrateSession();
    expect(result.restored).toBe(false);
  });

  it("returns no restoration for malformed card data", () => {
    const session = JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      projectId: nudgeUiProjectId,
      cards: [{ id: 123, url: null }],
      camera: { x: 0, y: 0, zoom: 1 },
    });
    localStorage.setItem(storageKey(nudgeUiProjectId), session);
    const result = hydrateSession();
    expect(result.restored).toBe(false);
  });






  it("returns no restoration for bad camera data", () => {
    const session = JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      projectId: nudgeUiProjectId,
      cards: [],
      camera: { x: "not-a-number", y: 0, zoom: 1 },
    });
    localStorage.setItem(storageKey(nudgeUiProjectId), session);
    const result = hydrateSession();
    expect(result.restored).toBe(false);
  });

  it("hydrates cards with null titles", () => {
    const card = addCanvasCard(localUrl("/page"));
    persistSession();

    for (const c of getCanvasCards()) removeCanvasCardStore(c.id);

    const result = hydrateSession();
    expect(result.restored).toBe(true);
    const cards = getCanvasCards();
    expect(cards).toHaveLength(1);
    expect(cards[0]!.title).toBeNull();
  });

});

describe("sessionStore clear session", () => {
  beforeEach(resetAllState);
  afterEach(resetAllState);

  it("clears the selected frame's changes and comments as one step that undo and redo replay", () => {
    resetDrafts();
    const card = addCanvasCard(localUrl("/first"));
    loadDrafts(nudgeUiProjectId);
    activateDraftForCard(card.id);
    selectCard(card.id);
    appendChange(makeElementChange({ rawValue: "red" }));
    const element = document.createElement("button");
    element.dataset.cid = "Button";
    element.dataset.src = "src/Button.tsx:1:1";
    document.body.append(element);
    const note: ElementComment = {
      id: "note", route: localUrl("/first"), target: captureRenderedInstance(element)!,
      tag: "button", note: "Make this bigger", baseline: "", viewport: "", handedOff: false,
    };
    saveComment(note);
    try {
      clearSelectedFrameChanges();
      expect(getDraftContentsForCard(card.id)?.changes).toEqual([]);
      expect(getComments()).toEqual([]);

      expect(undo()).toBe(true);
      expect(getDraftContentsForCard(card.id)?.changes[0]).toMatchObject({ rawValue: "red" });
      expect(getComments()).toEqual([note]);

      expect(redo()).toBe(true);
      expect(getDraftContentsForCard(card.id)?.changes).toEqual([]);
      expect(getComments()).toEqual([]);
    } finally {
      removeComment(note.id);
      resetDrafts();
    }
  });

  it("clears only the selected draft and preserves canvas geometry and other frame edits", () => {
    resetDrafts();
    const original = addCanvasCard(localUrl("/first"));
    const artifactId = "550e8400-e29b-41d4-a716-446655440000";
    const iteration = addCanvasIteration(original.id, artifactId)!;
    loadDrafts(nudgeUiProjectId);
    activateDraftForCard(original.id);
    appendChange(makeElementChange({ rawValue: "red" }));
    activateDraftForCard(iteration.id);
    appendChange(makeElementChange({ rawValue: "blue" }));
    selectCard(iteration.id);
    setBoardCamera({ x: 100, y: 200, zoom: 0.7 });
    const geometry = getCanvasCards();
    try {
      clearSelectedFrameChanges();
      expect(getDraftContentsForCard(iteration.id)?.changes).toEqual([]);
      expect(getDraftContentsForCard(original.id)?.changes[0]).toMatchObject({ rawValue: "red" });
      expect(getCanvasCards()).toEqual(geometry);
      expect(getBoardCamera()).toEqual({ x: 100, y: 200, zoom: 0.7 });
      persistSession();
      expect(localStorage.getItem(storageKey(nudgeUiProjectId))).not.toBeNull();
    } finally {
      resetDrafts();
    }
  });

  it("removes localStorage entry", () => {
    appendChange(makeElementChange());
    persistSession();
    expect(localStorage.getItem(storageKey(nudgeUiProjectId))).not.toBeNull();

    clearSession();
    expect(localStorage.getItem(storageKey(nudgeUiProjectId))).toBeNull();
  });

  it("clears all changes from the log", () => {
    appendChange(makeElementChange());
    appendChange(makeElementChange({ property: "color", rawValue: "purple" }));
    expect(getChangesList()).toHaveLength(2);

    clearSession();
    expect(getChangesList()).toHaveLength(0);
  });

  it("clears structural projections, histories, and host previews", () => {
    const target = document.createElement("button");
    target.dataset.cid = "Item";
    target.dataset.src = "src/List.tsx:8:1";
    target.textContent = "Second";
    document.body.append(target);
    createStructuralDelete(target, "delete-1");
    applyStructuralProjection(document, getStructuralChanges());
    expect(isDeletePreview(target)).toBe(true);

    clearSession();

    expect(getStructuralChanges()).toEqual([]);
    expect(isDeletePreview(target)).toBe(false);
  });

  it("clears all canvas cards", () => {
    addCanvasCard(localUrl("/about"));
    expect(getCanvasCards().length).toBeGreaterThan(0);

    clearSession();
    expect(getCanvasCards()).toHaveLength(0);
  });

  it("resets camera to default", () => {
    setBoardCamera({ x: 100, y: 200, zoom: 3 });
    clearSession();
    const camera = getBoardCamera();
    expect(camera.x).toBe(0);
    expect(camera.y).toBe(0);
    expect(camera.zoom).toBe(1);
  });
});

describe("sessionStore restore count", () => {
  beforeEach(resetAllState);
  afterEach(resetAllState);

  it("getRestoreCount starts at 0", () => {
    expect(getRestoreCount()).toBe(0);
  });

  it("setRestoreCount and getRestoreCount round-trip", () => {
    setRestoreCount(3);
    expect(getRestoreCount()).toBe(3);
  });

  it("clearRestoreCount resets to 0", () => {
    setRestoreCount(5);
    clearRestoreCount();
    expect(getRestoreCount()).toBe(0);
  });
});

describe("sessionStore auto-save", () => {
  beforeEach(resetAllState);
  afterEach(resetAllState);

  it("scheduleAutoSave persists when enabled (after the debounce window)", () => {
    vi.useFakeTimers();
    try {
      enableAutoSave();
      appendChange(makeElementChange());
      scheduleAutoSave();

      expect(localStorage.getItem(storageKey(nudgeUiProjectId))).toBeNull();
      vi.advanceTimersByTime(600);
      expect(localStorage.getItem(storageKey(nudgeUiProjectId))).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("scheduleAutoSave no-ops when not enabled", () => {
    appendChange(makeElementChange());
    scheduleAutoSave();

    const raw = localStorage.getItem(storageKey(nudgeUiProjectId));
    expect(raw).toBeNull();
  });

  it("flushes a first debounced edit on beforeunload", () => {
    vi.useFakeTimers();
    try {
      enableAutoSave();
      appendChange(makeElementChange());
      scheduleAutoSave();

      expect(localStorage.getItem(storageKey(nudgeUiProjectId))).toBeNull();
      window.dispatchEvent(new Event("beforeunload"));
      expect(localStorage.getItem(storageKey(nudgeUiProjectId))).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not overwrite an externally updated session when clean", () => {
    vi.useFakeTimers();
    try {
      enableAutoSave();
      appendChange(makeElementChange());
      scheduleAutoSave();
      vi.advanceTimersByTime(600);

      const externalSession = JSON.stringify({ source: "another-tab" });
      localStorage.setItem(storageKey(nudgeUiProjectId), externalSession);
      window.dispatchEvent(new Event("beforeunload"));

      expect(localStorage.getItem(storageKey(nudgeUiProjectId))).toBe(externalSession);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a pending autosave when the session is cleared", () => {
    vi.useFakeTimers();
    try {
      enableAutoSave();
      appendChange(makeElementChange());
      scheduleAutoSave();
      clearSession();
      vi.advanceTimersByTime(600);

      expect(localStorage.getItem(storageKey(nudgeUiProjectId))).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("sessionStore round trip", () => {
  beforeEach(resetAllState);
  afterEach(resetAllState);






  it("full round-trip preserves canvas state", () => {
    const card = addCanvasCard(localUrl("/page1"), "Page 1");
    addCanvasCard(localUrl("/page2"), "Page 2");
    setBoardCamera({ x: 42, y: 7, zoom: 0.5 });
    persistSession();

    for (const c of getCanvasCards()) removeCanvasCardStore(c.id);
    setBoardCamera({ x: 0, y: 0, zoom: 1 });

    hydrateSession();

    const cards = getCanvasCards();
    expect(cards).toHaveLength(2);
    const camera = getBoardCamera();
    expect(camera.x).toBe(42);
    expect(camera.y).toBe(7);
    expect(camera.zoom).toBe(0.5);
  });
});

describe("sessionStore seen artifacts", () => {
  beforeEach(() => { resetAllState(); resetArtifactArrivals(); });
  afterEach(() => { resetAllState(); resetArtifactArrivals(); });

  it("saves the artifacts the Canvas has seen and restores them", () => {
    addCanvasCard(localUrl("/page1"), "Page 1");
    hydrateKnownArtifactIds(["pricing-a-00000001"]);
    persistSession();
    expect(JSON.parse(localStorage.getItem(storageKey(nudgeUiProjectId))!).knownArtifactIds).toEqual(["pricing-a-00000001"]);

    hydrateKnownArtifactIds(null);
    expect(hydrateSession().restored).toBe(true);
    expect(getKnownArtifactIds()).toEqual(["pricing-a-00000001"]);
  });

  it("restores a session saved without them, or with a list that does not read, and starts unknown", () => {
    addCanvasCard(localUrl("/page1"), "Page 1");
    persistSession();
    const saved = JSON.parse(localStorage.getItem(storageKey(nudgeUiProjectId))!);
    expect(saved).not.toHaveProperty("knownArtifactIds");
    localStorage.setItem(storageKey(nudgeUiProjectId), JSON.stringify({ ...saved, knownArtifactIds: ["../escape"] }));

    hydrateKnownArtifactIds(["stale-00000001"]);
    expect(hydrateSession().restored).toBe(true);
    expect(getCanvasCards()).toHaveLength(1);
    expect(getKnownArtifactIds()).toBeNull();
  });
});

describe("sessionStore exclusions", () => {
  beforeEach(resetAllState);
  afterEach(resetAllState);

  it("does not persist undo/redo stacks", () => {
    appendChange(makeElementChange());
    appendChange(makeElementChange({ property: "color", rawValue: "red" }));
    persistSession();

    const raw = localStorage.getItem(storageKey(nudgeUiProjectId));
    const parsed = JSON.parse(raw!);
    expect(parsed.undoStack).toBeUndefined();
    expect(parsed.redoStack).toBeUndefined();
  });

  it("does not persist selection state", () => {
    appendChange(makeElementChange());
    persistSession();

    const raw = localStorage.getItem(storageKey(nudgeUiProjectId));
    const parsed = JSON.parse(raw!);
    expect(parsed.selection).toBeUndefined();
    expect(parsed.selectedElement).toBeUndefined();
  });

  it("does not persist preview verification results", () => {
    appendChange(makeElementChange());
    persistSession();

    const raw = localStorage.getItem(storageKey(nudgeUiProjectId));
    expect(raw).not.toContain("previewResult");
    expect(raw).not.toContain("computedValue");
  });
});

it("restores the canvas presentation and preserves the camera when returning from Focus", () => {
  addCanvasCard(localUrl("/page"));
  setCanvasPresentation("canvas");
  const camera = { x: 320, y: -80, zoom: 0.7 };
  setBoardCamera(camera);
  persistSession();
  hydrateCanvasStore([], { x: 0, y: 0, zoom: 1 });
  expect(hydrateSession().restored).toBe(true);
  expect(getCanvasPresentation()).toBe("canvas");
  setCanvasPresentation("focus");
  setCanvasPresentation("canvas");
  expect(getBoardCamera()).toEqual(camera);
  resetAllState();
});
