// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from "vitest";
import { activateIframeWorkspace, getCanvasCards, hydrateCanvasStore, updateCardUrl } from "../canvas/canvasStore.ts";
import { enablePageSurface } from "../canvas/pageSurface.ts";
import { computeProjectionForCard, resetProjectionRevision } from "../canvas/projection.ts";
import type { ElementChangeRecord } from "../changes/types.ts";
import { startWorkspaceController } from "../workspace/controller.ts";
import {
  activateDraftForCard,
  appendChanges,
  getDraftContentsForCard,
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
  ["a load of another page", "/settings"],
])("keeps projecting a frame's edits after %s", (_, destination) => {
  const card = editedFrame("/prototypes/voicegen");
  updateCardUrl(card.id, page(destination));

  expect(computeProjectionForCard(card.id).css).toContain("padding-left: 32px");
  expect(getDraftContentsForCard(card.id)?.changes).toMatchObject([{ rawValue: "32px" }]);
});

it("keeps one history across pages, and undo stays on the page the frame shows", () => {
  const card = activateIframeWorkspace(page("/prototypes/voicegen"), { width: 800, height: 600 })!;
  controller = startWorkspaceController();
  appendChanges([padding]);
  updateCardUrl(card.id, page("/prototypes/voicegen/generate/session-1"));
  appendChanges([{ ...padding, property: "padding-right", rawValue: "24px" }]);

  expect(getDraftContentsForCard(card.id)?.changes).toHaveLength(2);
  expect(undo()).toBe(true);
  expect(getCanvasCards()[0]!.content).toMatchObject({ url: page("/prototypes/voicegen/generate/session-1") });
  expect(computeProjectionForCard(card.id).css).toContain("padding-left: 32px");
});

it("keeps the page surface's edits when the inspected page changes its URL", () => {
  enablePageSurface();
  const card = activateIframeWorkspace(page("/prototypes/voicegen"), { width: 800, height: 600 }, { replaceActiveCard: true })!;
  loadDrafts("same-document", { persistent: false });
  activateDraftForCard(card.id);
  appendChanges([padding]);
  updateCardUrl(card.id, page("/prototypes/voicegen/generate/session-1"));
  expect(computeProjectionForCard(card.id).css).toContain("padding-left: 32px");

  activateIframeWorkspace(page("/prototypes/voicegen/generate/session-1"), { width: 800, height: 600 }, { replaceActiveCard: true });
  expect(computeProjectionForCard(card.id).css).toContain("padding-left: 32px");
});
