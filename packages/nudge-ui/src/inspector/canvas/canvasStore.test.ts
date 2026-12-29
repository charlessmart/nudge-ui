import { contentSourceUrl } from "./frameContent.ts";
// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  getCanvasCardLabel,
  getCanvasCards,
  addCanvasCard,
  removeCanvasCard,
  updateCardTitle,
  updateCardUrl,
  duplicateCard,
  findCardByNormalizedUrl,
  focusCard,
  getFocusedCardId,
  selectCard,
  deselectCard,
  getSelectedCardId,
  hydrateCanvasStore,
  resizeCard,
  fitAllCards,
  subscribe,
  activateIframeWorkspace,
  PRIMARY_CARD_INSET,
  setCardPosition,
  addCanvasIteration,
  placeDesigns,
  syncDesigns,
  findCardByArtifactId,
  CARD_GAP,
  setBoardViewportProvider,
  canRemoveCanvasCard,
  getActivePage,
  getFlowCards,
  getOpenComponent,
  getPageCards,
  openFlowCards,
  returnToCanvas,
  showComponent,
  syncFlowCards,
} from "./canvasStore.ts";
import { COMPONENTS_PAGE, MAIN_PAGE } from "./canvasPages.ts";
import { hydratePlaces } from "./places.ts";
import type { FlowDefinition } from "../../transport/flows.ts";
import {
  getBoardCamera,
  getCanvasPresentation,
  setBoardCamera,
  hasFitAllRan,
  resetFitAllFlag,
  MIN_CAMERA_ZOOM,
  MAX_CAMERA_ZOOM,
  setCanvasPresentation,
  subscribeCanvasView,
} from "./viewStore.ts";
import { normalizeUrl } from "./normalizeUrl.ts";
import { clearSessionUndoHistory, sessionTimeline } from "../workspace/timeline.ts";

function resetAllCards(): void {
  setCanvasPresentation("canvas");
  resetFitAllFlag();
  for (const card of getCanvasCards()) {
    removeCanvasCard(card.id);
  }
}

function resetCameraToDefault(): void {
  setBoardCamera({ x: 0, y: 0, zoom: 1 });
}

describe("canvasStore card operations", () => {
  beforeEach(resetAllCards);

  it("addCanvasCard appends a card with position and notifies listeners", () => {
    const card = addCanvasCard("http://localhost:5173/about", "About");
    expect(card.id).toMatch(/^card-/);
    expect(contentSourceUrl(card.content)).toBe("http://localhost:5173/about");
    expect(card.title).toBe("About");
    expect(card.x).toBeGreaterThanOrEqual(0);
    expect(card.y).toBeGreaterThanOrEqual(0);
    expect(card.width).toBeGreaterThan(0);
    expect(card.height).toBeGreaterThan(0);
    expect(getCanvasCards()).toHaveLength(1);
  });

  it("addCanvasCard with missing title stores null", () => {
    const card = addCanvasCard("http://localhost:5173/other");
    expect(card.title).toBeNull();
  });

  it("new cards are placed to the right of existing cards", () => {
    const a = addCanvasCard("http://localhost:5173/about", "About");
    const b = addCanvasCard("http://localhost:5173/contact", "Contact");
    const cards = getCanvasCards();
    const cardA = cards.find((c) => c.id === a.id)!;
    const cardB = cards.find((c) => c.id === b.id)!;
    expect(cardB.x).toBeGreaterThanOrEqual(cardA.x + cardA.width);
    expect(cardB.y).toBe(cardA.y);
  });

  it("new cards inherit the most recently used card size", () => {
    const first = addCanvasCard("http://localhost:5173/about", "About");
    resizeCard(first.id, 500, 400);
    const second = addCanvasCard("http://localhost:5173/contact", "Contact");
    const cards = getCanvasCards();
    const cardB = cards.find((c) => c.id === second.id)!;
    expect(cardB.width).toBe(500);
    expect(cardB.height).toBe(400);
  });

  it("duplicateCard inherits most recently used card size", () => {
    const first = addCanvasCard("http://localhost:5173/about", "About");
    resizeCard(first.id, 600, 450);
    const copy = duplicateCard(first.id);
    expect(copy).not.toBeNull();
    expect(copy!.width).toBe(600);
    expect(copy!.height).toBe(450);
  });

  it("removeCanvasCard removes the card and notifies", () => {
    const card = addCanvasCard("http://localhost:5173/about", "About");
    removeCanvasCard(card.id);
    expect(getCanvasCards()).toEqual([]);
  });

  it("removeCanvasCard keeps the iframe workspace active when the last card is removed", () => {
    addCanvasCard("http://localhost:5173/about", "About");
    const cards = getCanvasCards();
    for (const card of cards) {
      removeCanvasCard(card.id);
    }
    expect(getCanvasCards()).toEqual([]);
  });

  it("removeCanvasCard no-ops for unknown id", () => {
    const card = addCanvasCard("http://localhost:5173/about", "About");
    removeCanvasCard("nonexistent");
    expect(getCanvasCards()).toHaveLength(1);
  });

  it("updateCardTitle updates an existing card title and notifies", () => {
    const card = addCanvasCard("http://localhost:5173/about", "About");
    updateCardTitle(card.id, "Updated About");
    expect(getCanvasCards()[0]!.title).toBe("Updated About");
  });

  it("updateCardUrl updates an existing card url", () => {
    const card = addCanvasCard("http://localhost:5173/about", "About");
    updateCardUrl(card.id, "http://localhost:5173/other");
    expect(contentSourceUrl(getCanvasCards()[0]!.content)).toBe("http://localhost:5173/other");
  });

  it("subscribe fires on card changes", () => {
    const counts: number[] = [];
    let count = 0;
    const unsub = subscribe(() => counts.push(count++));

    addCanvasCard("http://localhost:5173/about", "About");
    const card = getCanvasCards()[0]!;
    updateCardTitle(card.id, "New Title");
    removeCanvasCard(card.id);

    expect(counts).toEqual([0, 1, 2]);
    unsub();
  });
});

describe("iframe workspace startup", () => {
  beforeEach(() => {
    resetAllCards();
    resetCameraToDefault();
  });

  it("fits the first application card inside the measured board at 100 percent", () => {
    const card = activateIframeWorkspace(
      new URL("/playground", window.location.href).href,
      { width: 1200, height: 800 },
    );

    expect(card).toMatchObject({
      title: null,
      width: 1200 - PRIMARY_CARD_INSET * 2,
      height: 800 - PRIMARY_CARD_INSET * 2,
    });
    expect(getBoardCamera()).toEqual({
      x: PRIMARY_CARD_INSET,
      y: PRIMARY_CARD_INSET,
      zoom: 1,
    });
    expect(getFocusedCardId()).toBe(card?.id);
  });

  it("opens the first Focus card at the full board width so it stays snapped to the board", () => {
    const card = activateIframeWorkspace(
      new URL("/playground", window.location.href).href,
      { width: 1200, height: 800 },
      { fillBoardWidth: true },
    );

    expect(card?.width).toBe(1200);
  });

  it("focuses a restored target without changing its size or camera", () => {
    const target = new URL("/playground", window.location.href).href;
    hydrateCanvasStore([{
      id: "card-42",
      content: { kind: "route", url: target },
      title: "Application title",
      x: 120,
      y: 80,
      width: 713,
      height: 509,
    }], { x: -91, y: 37, zoom: 0.75 });

    activateIframeWorkspace(target, { width: 1200, height: 800 });

    expect(getCanvasCards()[0]).toMatchObject({ width: 713, height: 509 });
    expect(getBoardCamera()).toEqual({ x: -91, y: 37, zoom: 0.75 });
    expect(getFocusedCardId()).toBe("card-42");
  });

  it("keeps a non-undoable activated card out of session history", () => {
    activateIframeWorkspace(new URL("/playground", window.location.href).href, { width: 1200, height: 800 });
    clearSessionUndoHistory();

    const seeded = activateIframeWorkspace(new URL("/seeded", window.location.href).href, { width: 1200, height: 800 }, { undoable: false });

    expect(getCanvasCards().map((card) => card.id)).toContain(seeded?.id);
    expect(sessionTimeline.status().canUndo).toBe(false);
  });

  it("applies an explicit entry fragment to a restored route without duplicating it", () => {
    const target = new URL("/playground#before", window.location.href).href;
    hydrateCanvasStore([{
      id: "card-42", content: { kind: "route", url: target }, title: null,
      x: 0, y: 0, width: 713, height: 509,
    }], { x: 0, y: 0, zoom: 1 });

    const requested = new URL("/playground#requested", window.location.href).href;
    activateIframeWorkspace(requested, { width: 1200, height: 800 });

    expect(getCanvasCards()).toHaveLength(1);
    expect(getCanvasCards()[0]).toMatchObject({
      content: { kind: "route", url: requested, navigationUrl: requested },
    });
    expect(getFocusedCardId()).toBe("card-42");
  });

  it("keeps the restored focused duplicate when routes normalize to the same URL", () => {
    const first = new URL("/playground#first", window.location.href).href;
    const focused = new URL("/playground#focused", window.location.href).href;
    hydrateCanvasStore([
      { id: "card-41", content: { kind: "route", url: first }, title: null, x: 0, y: 0, width: 600, height: 400 },
      { id: "card-42", content: { kind: "route", url: focused }, title: null, x: 640, y: 0, width: 600, height: 400 },
    ], { x: 0, y: 0, zoom: 1 }, "card-42");

    const requested = new URL("/playground#requested", window.location.href).href;
    activateIframeWorkspace(requested, { width: 1200, height: 800 });

    expect(getFocusedCardId()).toBe("card-42");
    expect(contentSourceUrl(getCanvasCards().find((card) => card.id === "card-41")?.content)).toBe(first);
    expect(getCanvasCards().find((card) => card.id === "card-42")).toMatchObject({
      content: { kind: "route", url: requested, navigationUrl: requested },
    });
  });

  it("adds and focuses a new editor target without removing restored cards", () => {
    const restored = addCanvasCard(new URL("/first", window.location.href).href, "First");
    resizeCard(restored.id, 640, 480);
    const next = activateIframeWorkspace(
      new URL("/second", window.location.href).href,
      { width: 1200, height: 800 },
    );

    expect(getCanvasCards()).toHaveLength(2);
    expect(getCanvasCards()[0]).toMatchObject({ id: restored.id, width: 640, height: 480 });
    expect(next).toMatchObject({ width: 640, height: 480 });
    expect(getFocusedCardId()).toBe(next?.id);
  });

  it("replaces the active focus route without adding a frame or changing its geometry", () => {
    const first = activateIframeWorkspace(new URL("/first", window.location.href).href, { width: 1200, height: 800 })!;
    const other = addCanvasCard(new URL("/other", window.location.href).href);
    const camera = getBoardCamera();
    const requested = new URL("/other", window.location.href).href;
    const next = activateIframeWorkspace(requested, { width: 1200, height: 800 }, { replaceActiveCard: true });
    expect(getCanvasCards()).toHaveLength(2);
    expect(next).toMatchObject({ id: first.id, content: { kind: "route", url: requested, navigationUrl: requested }, x: first.x, y: first.y, width: first.width, height: first.height });
    expect(getCanvasCards().find((card) => card.id === other.id)).toEqual(other);
    expect(getBoardCamera()).toEqual(camera);
    expect(getFocusedCardId()).toBe(first.id);
  });
});

describe("new frames in Focus", () => {
  beforeEach(() => {
    resetAllCards();
    setCanvasPresentation("focus");
    setBoardViewportProvider(() => ({ width: 1100, height: 700 }));
  });
  afterEach(() => setBoardViewportProvider(null));

  it("open snapped to the board's width", () => {
    const page = addCanvasCard("http://localhost:5173/about");
    resizeCard(page.id, 640, 480);
    expect(duplicateCard(page.id)?.width).toBe(1100);
    expect(addCanvasCard("http://localhost:5173/pricing").width).toBe(1100);
  });
});

describe("canvasStore duplicateCard", () => {
  beforeEach(resetAllCards);

  it("creates a new card with same URL but distinct ID and position", () => {
    const original = addCanvasCard("http://localhost:5173/about", "About");
    const copy = duplicateCard(original.id);

    expect(copy).not.toBeNull();
    expect(contentSourceUrl(copy!.content)).toBe(contentSourceUrl(original.content));
    expect(copy!.title).toBe(original.title);
    expect(copy!.id).not.toBe("linked");
    expect(copy!.id).toMatch(/^card-/);
    const cards = getCanvasCards();
    const origInStore = cards.find((c) => c.id === original.id)!;
    expect(copy!.x).toBeGreaterThanOrEqual(origInStore.x + origInStore.width);
  });

  it("duplicate notifies listeners", () => {
    const original = addCanvasCard("http://localhost:5173/about", "About");
    let fired = false;
    const unsub = subscribe(() => { fired = true; });
    duplicateCard(original.id);
    expect(fired).toBe(true);
    unsub();
  });

  it("returns null for non-existent source card", () => {
    const result = duplicateCard("nonexistent");
    expect(result).toBeNull();
  });
});

describe("canvasStore findCardByNormalizedUrl", () => {
  beforeEach(resetAllCards);

  it("finds a card by normalized URL ignoring hash", () => {
    addCanvasCard("http://localhost:5173/about", "About");

    const normalized = normalizeUrl("http://localhost:5173/about#section1");
    expect(normalized).not.toBeNull();
    const found = findCardByNormalizedUrl(normalized!);
    expect(found).toBeDefined();
    expect(contentSourceUrl(found!.content)).toBe("http://localhost:5173/about");
  });

  it("distinguishes cards by pathname", () => {
    addCanvasCard("http://localhost:5173/about", "About");

    const normalized = normalizeUrl("http://localhost:5173/contact");
    expect(normalized).not.toBeNull();
    const found = findCardByNormalizedUrl(normalized!);
    expect(found).toBeUndefined();
  });

  it("distinguishes cards by search params", () => {
    addCanvasCard("http://localhost:5173/about?tab=1", "Tab 1");

    const normalized = normalizeUrl("http://localhost:5173/about?tab=2");
    expect(normalized).not.toBeNull();
    const found = findCardByNormalizedUrl(normalized!);
    expect(found).toBeUndefined();
  });

  it("finds the correct card when multiple cards exist", () => {
    addCanvasCard("http://localhost:5173/about", "About");
    addCanvasCard("http://localhost:5173/contact", "Contact");

    const normalized = normalizeUrl("http://localhost:5173/contact");
    expect(normalized).not.toBeNull();
    const found = findCardByNormalizedUrl(normalized!);
    expect(found).toBeDefined();
    expect(found!.title).toBe("Contact");
  });

  it("returns first match when duplicate exists via duplicateCard", () => {
    const original = addCanvasCard("http://localhost:5173/about", "About");
    duplicateCard(original.id);

    const normalized = normalizeUrl("http://localhost:5173/about");
    expect(normalized).not.toBeNull();
    const found = findCardByNormalizedUrl(normalized!);
    expect(found).toBeDefined();
  });
});

describe("canvasStore focusCard", () => {
  beforeEach(resetAllCards);

  it("sets and returns the focused card ID", () => {
    const card = addCanvasCard("http://localhost:5173/about", "About");
    focusCard(card.id);
    expect(getFocusedCardId()).toBe(card.id);
  });

  it("notifies listeners when focused card changes", () => {
    const card = addCanvasCard("http://localhost:5173/about", "About");
    let fired = false;
    const unsub = subscribe(() => { fired = true; });
    focusCard(card.id);
    expect(fired).toBe(true);
    unsub();
  });

  it("adding a card keeps the focused card unchanged", () => {
    const card = addCanvasCard("http://localhost:5173/about", "About");
    focusCard(card.id);
    expect(getFocusedCardId()).toBe(card.id);
    const card2 = addCanvasCard("http://localhost:5173/other", "Other");
    expect(getFocusedCardId()).toBe(card.id);
  });
});

describe("canvasStore resizeCard", () => {
  beforeEach(resetAllCards);

  it("updates a card's width and height", () => {
    const card = addCanvasCard("http://localhost:5173/about", "About");
    resizeCard(card.id, 800, 600);
    const updated = getCanvasCards()[0]!;
    expect(updated.width).toBe(800);
    expect(updated.height).toBe(600);
  });

  it("updates a card's position when resizing from an anchored edge", () => {
    const card = addCanvasCard("http://localhost:5173/about", "About");
    resizeCard(card.id, 840, 600, { x: 60, y: card.y });
    expect(getCanvasCards()[0]).toMatchObject({
      x: 60,
      y: card.y,
      width: 840,
      height: 600,
    });
  });

  it("does not modify other card properties", () => {
    const card = addCanvasCard("http://localhost:5173/about", "About");
    resizeCard(card.id, 800, 600);
    const updated = getCanvasCards()[0]!;
    expect(updated.id).toBe(card.id);
    expect(contentSourceUrl(updated.content)).toBe(contentSourceUrl(card.content));
    expect(updated.title).toBe(card.title);
    expect(updated.x).toBe(card.x);
    expect(updated.y).toBe(card.y);
  });



  it("notifies listeners on resize", () => {
    const card = addCanvasCard("http://localhost:5173/about", "About");
    let fired = false;
    const unsub = subscribe(() => { fired = true; });
    resizeCard(card.id, 500, 400);
    expect(fired).toBe(true);
    unsub();
  });

  it("no-ops for unknown card id (no change)", () => {
    const card = addCanvasCard("http://localhost:5173/about", "About");
    resizeCard("nonexistent", 999, 999);
    const cards = getCanvasCards();
    expect(cards[0]!.width).toBe(card.width);
    expect(cards[0]!.height).toBe(card.height);
  });
});

describe("canvasStore camera", () => {
  beforeEach(() => {
    resetAllCards();
    resetCameraToDefault();
  });

  it("returns default camera initially", () => {
    const camera = getBoardCamera();
    expect(camera.x).toBe(0);
    expect(camera.y).toBe(0);
    expect(camera.zoom).toBe(1);
  });

  it("setBoardCamera updates camera state", () => {
    setBoardCamera({ x: 100, y: 200, zoom: 1.5 });
    const camera = getBoardCamera();
    expect(camera.x).toBe(100);
    expect(camera.y).toBe(200);
    expect(camera.zoom).toBe(1.5);
  });

  it("setBoardCamera clamps zoom to MIN_CAMERA_ZOOM", () => {
    setBoardCamera({ x: 0, y: 0, zoom: 0.01 });
    expect(MIN_CAMERA_ZOOM).toBe(0.1);
    expect(getBoardCamera().zoom).toBe(MIN_CAMERA_ZOOM);
  });

  it("setBoardCamera clamps zoom to MAX_CAMERA_ZOOM", () => {
    setBoardCamera({ x: 0, y: 0, zoom: 999 });
    expect(getBoardCamera().zoom).toBe(MAX_CAMERA_ZOOM);
  });

  it("notifies listeners on camera change", () => {
    let fired = false;
    const unsub = subscribeCanvasView(() => { fired = true; });
    setBoardCamera({ x: 10, y: 20, zoom: 2 });
    expect(fired).toBe(true);
    unsub();
  });

  it("centers the active card when entering Canvas", () => {
    const card = addCanvasCard("http://localhost:5173/about", "About");
    resizeCard(card.id, 800, 600);
    setCardPosition(card.id, 320, 180);
    focusCard(card.id);
    setBoardCamera({ x: -240, y: 560, zoom: 0.5 });

    setCanvasPresentation("canvas");

    expect(getBoardCamera()).toEqual({ x: -240, y: 560, zoom: 0.5 });
    expect(getCanvasCards()[0]).toMatchObject({
      x: 320,
      y: 180,
      width: 800,
      height: 600,
    });

    setCanvasPresentation("focus");
    setBoardCamera({ x: 900, y: -300, zoom: 2 });
    setCanvasPresentation("canvas");

    expect(getBoardCamera()).toEqual({ x: 900, y: -300, zoom: 2 });
    setCanvasPresentation("focus");
  });
});

describe("canvasStore fitAllCards", () => {
  beforeEach(() => {
    resetAllCards();
    resetCameraToDefault();
  });





  it("fits within an explicit board viewport and keeps zoom in range", () => {
    const card = addCanvasCard("http://localhost:5173/about", "About");
    resizeCard(card.id, 1200, 800);

    fitAllCards({ width: 640, height: 480 });

    const camera = getBoardCamera();
    expect(camera.zoom).toBeGreaterThanOrEqual(MIN_CAMERA_ZOOM);
    expect(camera.zoom).toBeLessThanOrEqual(MAX_CAMERA_ZOOM);
    expect(camera.x).toBeCloseTo(320 - 600 * camera.zoom);
    expect(camera.y).toBeCloseTo(240 - 400 * camera.zoom);
  });

  it("no-ops when no cards exist", () => {
    fitAllCards();
    const camera = getBoardCamera();
    expect(camera.x).toBe(0);
    expect(camera.y).toBe(0);
    expect(camera.zoom).toBe(1);
  });

  it("notifies listeners when fit runs", () => {
    addCanvasCard("http://localhost:5173/about", "About");
    let fired = false;
    const unsub = subscribeCanvasView(() => { fired = true; });
    fitAllCards();
    expect(fired).toBe(true);
    unsub();
  });

  it("marks fitAllRan as true after running", () => {
    addCanvasCard("http://localhost:5173/about", "About");
    expect(hasFitAllRan()).toBe(false);
    fitAllCards();
    expect(hasFitAllRan()).toBe(true);
  });
});

describe("canvasStore world coordinate card placement", () => {
  beforeEach(resetAllCards);



  it("subsequent cards are placed to the right with gap", () => {
    const a = addCanvasCard("http://localhost:5173/a", "A");
    resizeCard(a.id, 400, 300);

    const b = addCanvasCard("http://localhost:5173/b", "B");
    resizeCard(b.id, 500, 400);

    const cards = getCanvasCards();
    const cardA = cards.find((c) => c.id === a.id)!;
    const cardB = cards.find((c) => c.id === b.id)!;

    expect(cardB.x).toBeGreaterThanOrEqual(cardA.x + cardA.width);
    expect(cardB.y).toBe(cardA.y);

    const c = addCanvasCard("http://localhost:5173/c", "C");
    const allCards = getCanvasCards();
    const cardC = allCards.find((card) => card.id === c.id)!;
    const cardB2 = allCards.find((card) => card.id === b.id)!;
    expect(cardC.x).toBeGreaterThanOrEqual(cardB2.x + cardB2.width);
  });

  it("duplicated card is inserted before the next unrelated card", () => {
    const a = addCanvasCard("http://localhost:5173/a", "A");
    resizeCard(a.id, 400, 300);

    const b = addCanvasCard("http://localhost:5173/b", "B");
    resizeCard(b.id, 300, 300);

    const copy = duplicateCard(a.id);
    expect(copy).not.toBeNull();

    const cards = getCanvasCards();
    const cardB = cards.find((c) => c.id === b.id)!;
    expect(copy!.x).toBe(440);
    expect(cardB.x).toBe(copy!.x + copy!.width + CARD_GAP);
  });

  it("cards maintain stable positions regardless of card removal", () => {
    const a = addCanvasCard("http://localhost:5173/a", "A");
    resizeCard(a.id, 400, 300);
    const b = addCanvasCard("http://localhost:5173/b", "B");
    resizeCard(b.id, 400, 300);

    const before = getCanvasCards();
    const firstPos = { x: before.find((c) => c.id === a.id)!.x, y: before.find((c) => c.id === a.id)!.y };

    removeCanvasCard(b.id);

    const remaining = getCanvasCards()[0]!;
    expect(remaining.x).toBe(firstPos.x);
    expect(remaining.y).toBe(firstPos.y);
  });


});

describe("canvasStore coordinate conversion (resize at zoom)", () => {
  beforeEach(resetAllCards);



  it("resize allows dimensions below minimum at store level (UI enforces)", () => {
    const card = addCanvasCard("http://localhost:5173/about", "About");
    resizeCard(card.id, 400, 300);

    resizeCard(card.id, 190, 140);
    const updated = getCanvasCards()[0]!;
    expect(updated.width).toBe(190);
    expect(updated.height).toBe(140);
  });
});

describe("canvasStore card selection", () => {
  beforeEach(resetAllCards);

  it("starts with no selected card", () => {
    expect(getSelectedCardId()).toBeNull();
  });

  it("selectCard sets the selected card ID", () => {
    const card = addCanvasCard("http://localhost:5173/about", "About");
    selectCard(card.id);
    expect(getSelectedCardId()).toBe(card.id);
  });

  it("deselectCard clears the selected card ID", () => {
    const card = addCanvasCard("http://localhost:5173/about", "About");
    selectCard(card.id);
    deselectCard();
    expect(getSelectedCardId()).toBeNull();
  });

  it("selectCard notifies listeners", () => {
    const card = addCanvasCard("http://localhost:5173/about", "About");
    let fired = false;
    const unsub = subscribe(() => { fired = true; });
    selectCard(card.id);
    expect(fired).toBe(true);
    unsub();
  });

  it("deselectCard notifies listeners", () => {
    const card = addCanvasCard("http://localhost:5173/about", "About");
    selectCard(card.id);
    let fired = false;
    const unsub = subscribe(() => { fired = true; });
    deselectCard();
    expect(fired).toBe(true);
    unsub();
  });



  it("removes selection when selected card is removed", () => {
    const card = addCanvasCard("http://localhost:5173/about", "About");
    selectCard(card.id);
    removeCanvasCard(card.id);
    expect(getSelectedCardId()).toBeNull();
  });

  it("selects a remaining card when the active card is removed", () => {
    const remaining = addCanvasCard("http://localhost:5173/about", "About");
    const removed = addCanvasCard("http://localhost:5173/contact", "Contact");
    selectCard(removed.id);

    removeCanvasCard(removed.id);

    expect(getSelectedCardId()).toBe(remaining.id);
    expect(getFocusedCardId()).toBe(remaining.id);
  });

  it("maintains selection when non-selected card is removed", () => {
    const cardA = addCanvasCard("http://localhost:5173/about", "About");
    const cardB = addCanvasCard("http://localhost:5173/contact", "Contact");
    selectCard(cardA.id);
    removeCanvasCard(cardB.id);
    expect(getSelectedCardId()).toBe(cardA.id);
  });

  it("selecting a different card replaces the selection", () => {
    const cardA = addCanvasCard("http://localhost:5173/about", "About");
    const cardB = addCanvasCard("http://localhost:5173/contact", "Contact");
    selectCard(cardA.id);
    selectCard(cardB.id);
    expect(getSelectedCardId()).toBe(cardB.id);
  });

  it("hydrateCanvasStore clears selection", () => {
    const card = addCanvasCard("http://localhost:5173/about", "About");
    selectCard(card.id);
    hydrateCanvasStore([card], { x: 0, y: 0, zoom: 1 });
    expect(getSelectedCardId()).toBeNull();
  });
});


describe("independent linked live frames", () => {
  beforeEach(resetAllCards);

  it("inserts a duplicate beside its source and makes room among individual neighbors", () => {
    const source = addCanvasCard("http://localhost:5173/first");
    resizeCard(source.id, 400, 300);
    const neighbor = addCanvasCard("http://localhost:5173/second");
    const neighborCopy = duplicateCard(neighbor.id)!;
    const copy = duplicateCard(source.id)!;
    const snapshot = getCanvasCards();
    const original = snapshot.find((card) => card.id === source.id)!;
    const next = snapshot.find((card) => card.id === neighbor.id)!;
    const nextCopy = snapshot.find((card) => card.id === neighborCopy.id)!;
    expect(copy.x).toBe(original.x + original.width + CARD_GAP);
    expect(next.x).toBe(copy.x + copy.width + CARD_GAP);
    expect(nextCopy.x - next.x).toBe(400 + CARD_GAP);
  });

  it("moves, resizes, and removes a linked view without repositioning its peers", () => {
    const source = addCanvasCard("http://localhost:5173/first");
    resizeCard(source.id, 400, 300);
    const copy = duplicateCard(source.id)!;
    setCardPosition(copy.id, 800, 600);
    resizeCard(source.id, 500, 400, { x: -100, y: -100 });
    expect(getCanvasCards()).toMatchObject([
      { id: source.id, x: -100, y: -100, width: 500, height: 400 },
      { id: copy.id, x: 800, y: 600, width: 400, height: 300 },
    ]);
    removeCanvasCard(copy.id);
    expect(getCanvasCards()).toMatchObject([{ id: source.id, x: -100, y: -100, width: 500, height: 400 }]);
  });

  it("puts an unlinked frame under what it was made from, clear of the frames that are there", () => {
    const source = addCanvasCard("http://localhost:5173/first");
    resizeCard(source.id, 400, 300);
    const before = getCanvasCards();
    const first = addCanvasIteration(source.id, "first-00000001", { title: "/first" })!;
    const second = addCanvasIteration(source.id, "first-2-00000002")!;
    const dropped = addCanvasIteration(first.id, "first-3-00000003", { position: { x: -100, y: 450 } })!;
    expect(getCanvasCards()).toEqual([...before, first, second, dropped]);
    expect(first).toMatchObject({ title: "/first", x: 0, y: 380, width: 400, height: 300 });
    expect(second).toMatchObject({ x: 0, y: 760 });
    expect(dropped).toMatchObject({ x: -100, y: 450 });
    hydrateCanvasStore([], { x: 0, y: 0, zoom: 1 });
  });

  it("adds a saved iteration at its captured size and reuses the frame already showing it", () => {
    const artifact = {
      id: "550e8400-e29b-41d4-a716-446655440002",
      sourceUrl: "http://localhost:5173/pricing",
      title: "Pricing draft",
      capturedAt: 20,
      viewport: { width: 1024, height: 768 },
    };
    const [first] = placeDesigns([artifact]);
    expect(first).toMatchObject({
      content: { kind: "iteration", artifactId: artifact.id, sourceUrl: `${window.location.origin}/pricing` },
      title: "Pricing draft",
      width: 1024,
      height: 768,
    });

    expect(placeDesigns([{ ...artifact, title: "Duplicate" }])).toEqual([]);
    expect(findCardByArtifactId(artifact.id)?.id).toBe(first!.id);
  });

});

describe("what is on disk", () => {
  const flow: FlowDefinition = {
    version: 1, id: "checkout", title: "Checkout", edges: [], viewport: { width: 400, height: 800 },
    states: [{ id: "cart", label: "Cart", route: "/cart" }, { id: "paid", label: "Paid", route: "/paid" }],
  };
  const design = (id: string, width = 600) => ({ id, sourceUrl: "/pricing", title: id, capturedAt: 1, viewport: { width, height: 500 } });
  const places = (cards: readonly { x: number; y: number }[]) => cards.map(({ x, y }) => ({ x, y }));
  let app: ReturnType<typeof addCanvasCard>;

  beforeEach(() => {
    hydrateCanvasStore([], { x: 0, y: 0, zoom: 1 });
    hydratePlaces(new Map());
    clearSessionUndoHistory();
    app = addCanvasCard("http://localhost:5173/first");
    resizeCard(app.id, 800, 600);
    selectCard(app.id);
    setCanvasPresentation("canvas");
  });

  it("puts designs in a row under everything, and leaves the view alone", () => {
    const camera = getBoardCamera();
    const [first, second] = placeDesigns([design("a-00000001"), design("b-00000002", 700)]);
    expect(first).toMatchObject({ x: 0, y: 1000 });
    expect(second).toMatchObject({ x: 600 + CARD_GAP, y: 1000 });
    expect(placeDesigns([design("c-00000003"), design("a-00000001")])).toMatchObject([{ x: 1300 + 2 * CARD_GAP, y: 1000 }]);
    expect(getSelectedCardId()).toBe(app.id);
    expect(getBoardCamera()).toEqual(camera);
    sessionTimeline.replay("undo", () => undefined);
    expect(getCanvasCards()).toHaveLength(3);
  });

  it("shows a hidden design where it was, unless something else came there", () => {
    const [card] = placeDesigns([design("a-00000001")]);
    setCardPosition(card!.id, 900, 50);
    resizeCard(card!.id, 640, 480);
    removeCanvasCard(card!.id, { undoable: true });
    expect(placeDesigns([design("a-00000001")])).toMatchObject([{ x: 900, y: 50, width: 640, height: 480 }]);

    removeCanvasCard(findCardByArtifactId("a-00000001")!.id);
    const other = addCanvasCard("http://localhost:5173/second");
    setCardPosition(other.id, 950, 60);
    expect(placeDesigns([design("a-00000001")])).toMatchObject([{ x: 0, width: 600, height: 500 }]);
  });

  it("takes away a design whose file is gone, and puts it back with its file", () => {
    const [shown, hidden] = placeDesigns([design("shown-00000001"), design("hidden-00000002")]);
    removeCanvasCard(hidden!.id);
    setCardPosition(shown!.id, 900, 50);
    selectCard(shown!.id);
    syncDesigns([], new Set(["shown-00000001", "hidden-00000002"]));
    expect(getCanvasCards().map(({ id }) => id)).toEqual([app.id]);
    expect(getSelectedCardId()).toBe(app.id);

    syncDesigns([design("shown-00000001"), design("hidden-00000002")], new Set());
    expect(places(getCanvasCards())).toEqual([{ x: 0, y: 0 }, { x: 900, y: 50 }]);
    expect(findCardByArtifactId("hidden-00000002")).toBeUndefined();
  });

  it("hides all of a flow at once, and shows it where it was", () => {
    placeDesigns([design("a-00000001")]);
    openFlowCards(flow);
    const [cart, paid] = getFlowCards("checkout");
    expect(places([cart!, paid!])).toEqual([{ x: 0, y: 1900 }, { x: 0, y: 2900 }]);
    setCardPosition(paid!.id, 3000, 1900);
    removeCanvasCard(cart!.id, { undoable: true });
    expect(getFlowCards("checkout")).toEqual([]);
    sessionTimeline.replay("undo", () => undefined);
    expect(getFlowCards("checkout")).toHaveLength(2);
    removeCanvasCard(paid!.id);
    openFlowCards(flow, "paid");
    expect(places(getFlowCards("checkout"))).toEqual([{ x: 0, y: 1900 }, { x: 3000, y: 1900 }]);
    expect(getCanvasCardLabel(getCanvasCards().find(({ id }) => id === getSelectedCardId())!)).toBe("Paid");
  });

  it("takes away a flow whose file is gone, unless a file could not be read, and puts it back with its file", () => {
    openFlowCards(flow);
    const before = places(getFlowCards("checkout"));
    syncFlowCards([], { complete: false });
    expect(getFlowCards("checkout"), "Its file may be the one that could not be read").toHaveLength(2);
    syncFlowCards([]);
    expect(getCanvasCards().map(({ id }) => id)).toEqual([app.id]);
    syncFlowCards([flow]);
    expect(places(getFlowCards("checkout"))).toEqual(before);

    removeCanvasCard(getFlowCards("checkout")[0]!.id);
    syncFlowCards([]);
    syncFlowCards([flow]);
    expect(getFlowCards("checkout"), "It was hidden").toEqual([]);
  });

  it("follows the states of a flow", () => {
    openFlowCards(flow);
    const [cart] = getFlowCards("checkout");
    syncFlowCards([{ ...flow, states: [{ id: "basket", label: "Basket", route: "/cart" }] }]);
    expect(getFlowCards("checkout")).toMatchObject([{ title: "Basket", y: cart!.y }]);
  });

  it("keeps the last frame of the app, and lets files come and go", () => {
    openFlowCards(flow);
    placeDesigns([design("a-00000001")]);
    expect(canRemoveCanvasCard(app.id)).toBe(false);
    expect(getCanvasCards().filter((card) => card.id !== app.id).every((card) => canRemoveCanvasCard(card.id))).toBe(true);
    addCanvasCard("http://localhost:5173/second");
    expect(canRemoveCanvasCard(app.id)).toBe(true);
  });

  it("puts a frame of the app beside the others, whatever is under them", () => {
    openFlowCards({ ...flow, viewport: { width: 5000, height: 800 } });
    const second = addCanvasCard("http://localhost:5173/second");
    expect(second).toMatchObject({ x: 800 + CARD_GAP, y: 0 });
    expect(getCanvasCardLabel(addCanvasCard("http://localhost:5173/cart")), "The state of a flow is no copy").toBe("/cart");
  });
});

describe("components", () => {
  it("shows every component in one frame, by itself, and leaves the canvas as it was", () => {
    hydrateCanvasStore([], { x: 0, y: 0, zoom: 1 });
    const app = addCanvasCard("http://localhost:5173/first");
    const other = addCanvasCard("http://localhost:5173/second");
    selectCard(other.id);
    setCanvasPresentation("canvas");
    setBoardCamera({ x: 7, y: 8, zoom: 0.5 });
    const frame = showComponent("src/Button#Button", "Button");
    expect(getActivePage()).toBe(COMPONENTS_PAGE);
    expect(getCanvasPresentation()).toBe("focus");
    expect(getOpenComponent()).toBe("src/Button#Button");
    expect(showComponent("src/Card#Card", "Card").id).toBe(frame.id);
    expect(getOpenComponent()).toBe("src/Card#Card");
    expect(getPageCards(COMPONENTS_PAGE)).toHaveLength(1);

    returnToCanvas();
    expect(getOpenComponent()).toBeNull();
    expect(getPageCards(MAIN_PAGE).map(({ id }) => id)).toEqual([app.id, other.id]);
    expect(getSelectedCardId()).toBe(other.id);
    expect(getCanvasPresentation()).toBe("canvas");
    expect(getBoardCamera()).toEqual({ x: 7, y: 8, zoom: 0.5 });
  });
});
