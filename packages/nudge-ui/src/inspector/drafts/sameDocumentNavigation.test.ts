// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from "vitest";
import { activateIframeWorkspace, getCanvasCards, hydrateCanvasStore, updateCardUrl } from "../canvas/canvasStore.ts";
import { enablePageSurface } from "../canvas/pageSurface.ts";
import { computeProjectionForCard, resetProjectionRevision } from "../canvas/projection.ts";
import type { ElementChangeRecord } from "../changes/types.ts";
import { addLinkedFrame } from "../workspace/commands.ts";
import { startWorkspaceController } from "../workspace/controller.ts";
import {
  activateDraftForCard,
  appendChanges,
  followSameDocumentNavigation,
  getDraftContentsForCard,
  getDraftForCard,
  loadDrafts,
  resetDrafts,
  undo,
} from "./store.ts";

const PROMPT = '[data-cid="PromptBox"][data-src="src/PromptBox.tsx:4:3"]';
const padding: ElementChangeRecord = {
  cid: "PromptBox", file: "src/PromptBox.tsx", line: 4, selector: PROMPT, property: "padding-left",
  oldToken: null, newToken: null, rawValue: "32px", source: { file: "src/PromptBox.tsx", line: 4, component: "PromptBox" },
};
const page = (path: string) => new URL(path, window.location.origin).href;

/** What the renderer reports after the app calls `history.pushState` or `replaceState`, or the user goes back. */
function sameDocumentNavigation(cardId: string, url: string): void {
  followSameDocumentNavigation(cardId, url);
}

/** What the renderer reports when a new document loads in the frame. */
function documentLoad(cardId: string, url: string): void {
  updateCardUrl(cardId, url);
}

beforeEach(() => {
  document.documentElement.setAttribute("data-nudge-ui-editor", "");
  resetDrafts();
  resetProjectionRevision();
  hydrateCanvasStore([], { x: 0, y: 0, zoom: 1 });
});
let controller: ReturnType<typeof startWorkspaceController> | undefined;
afterEach(() => {
  controller?.dispose();
  controller = undefined;
  document.documentElement.removeAttribute("data-nudge-ui-editor");
  resetDrafts();
});

function editedFrame(path: string) {
  const card = activateIframeWorkspace(page(path), { width: 800, height: 600 })!;
  loadDrafts("same-document", { persistent: false });
  activateDraftForCard(card.id);
  appendChanges([padding]);
  expect(computeProjectionForCard(card.id).css).toContain("padding-left: 32px");
  return card;
}

it.each([
  ["a query parameter", "/prototypes/voicegen?voice=ava"],
  ["a path change", "/prototypes/voicegen/generate/session-1"],
])("keeps projecting a frame's edits after %s within the same document", (_, destination) => {
  const card = editedFrame("/prototypes/voicegen");
  sameDocumentNavigation(card.id, page(destination));

  expect(computeProjectionForCard(card.id).css).toContain("padding-left: 32px");
  expect(getDraftContentsForCard(card.id)?.changes).toMatchObject([{ rawValue: "32px" }]);
});

it("keeps editing the same draft, so later edits and undo stay on the page the frame shows", () => {
  const card = activateIframeWorkspace(page("/prototypes/voicegen"), { width: 800, height: 600 })!;
  controller = startWorkspaceController();
  appendChanges([padding]);
  sameDocumentNavigation(card.id, page("/prototypes/voicegen/generate/session-1"));
  appendChanges([{ ...padding, property: "padding-right", rawValue: "24px" }]);

  expect(getDraftContentsForCard(card.id)?.changes).toHaveLength(2);
  expect(undo()).toBe(true);
  expect(getCanvasCards()[0]!.content).toMatchObject({ url: page("/prototypes/voicegen/generate/session-1") });
  expect(computeProjectionForCard(card.id).css).toContain("padding-left: 32px");
});

it("returns to the page's own draft when the app navigates back to it", () => {
  const card = editedFrame("/prototypes/voicegen");
  sameDocumentNavigation(card.id, page("/prototypes/voicegen?voice=ava"));
  sameDocumentNavigation(card.id, page("/prototypes/voicegen"));

  expect(getCanvasCards()[0]!.content).toEqual({ kind: "route", url: page("/prototypes/voicegen") });
  expect(computeProjectionForCard(card.id).css).toContain("padding-left: 32px");
});

it("uses the destination's own draft when nothing is pending", () => {
  const card = activateIframeWorkspace(page("/prototypes/voicegen"), { width: 800, height: 600 })!;
  loadDrafts("same-document", { persistent: false });
  sameDocumentNavigation(card.id, page("/settings"));

  expect(getDraftForCard(card.id)?.target ?? { route: null }).not.toMatchObject({ route: page("/prototypes/voicegen") });
  expect(getCanvasCards()[0]!.content).toEqual({ kind: "route", url: page("/settings") });
});

it("keeps the edits through a reload of the URL the app moved to, and drops them for another document", () => {
  const card = editedFrame("/prototypes/voicegen");
  sameDocumentNavigation(card.id, page("/prototypes/voicegen/generate/session-1"));

  documentLoad(card.id, page("/prototypes/voicegen/generate/session-1"));
  expect(computeProjectionForCard(card.id).css).toContain("padding-left: 32px");

  documentLoad(card.id, page("/settings"));
  expect(computeProjectionForCard(card.id).css).not.toContain("padding-left");
});

it("gives a linked breakpoint the same draft", () => {
  const card = editedFrame("/prototypes/voicegen");
  sameDocumentNavigation(card.id, page("/prototypes/voicegen?voice=ava"));
  const linked = addLinkedFrame(card.id)!;

  expect(getDraftForCard(linked.id)?.id).toBe(getDraftForCard(card.id)?.id);
});

it("keeps the page surface's edits when the inspected page changes its URL", () => {
  enablePageSurface();
  const card = activateIframeWorkspace(page("/prototypes/voicegen"), { width: 800, height: 600 }, { replaceActiveCard: true })!;
  loadDrafts("same-document", { persistent: false });
  activateDraftForCard(card.id);
  appendChanges([padding]);
  sameDocumentNavigation(card.id, page("/prototypes/voicegen/generate/session-1"));
  expect(computeProjectionForCard(card.id).css).toContain("padding-left: 32px");

  // A reload of the inspected page reopens its one card at the same URL.
  activateIframeWorkspace(page("/prototypes/voicegen/generate/session-1"), { width: 800, height: 600 }, { replaceActiveCard: true });
  expect(computeProjectionForCard(card.id).css).toContain("padding-left: 32px");
});
