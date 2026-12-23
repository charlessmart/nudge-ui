// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { activateIframeWorkspace, getCanvasCards, hydrateCanvasStore, removeCanvasCard, selectCard, updateCardUrl } from "../canvas/canvasStore.ts";
import type { ElementChangeRecord } from "../changes/types.ts";
import {
  activateDraftForCard,
  appendChanges,
  getActiveDraftChanges,
  getDraftContentsForCard,
  loadDrafts,
  redo,
  resetDrafts,
  undo,
} from "./store.ts";
import { startWorkspaceController } from "../workspace/controller.ts";
import { pageRoute } from "./model.ts";
import { addLinkedFrame } from "../workspace/commands.ts";
import { captureHandoffOwner, verifyAndReconcileHandoff } from "../prompt/handoffVerification.ts";
import { configureNudgeUiRuntime, getNudgeUiRuntimeConfig } from "../runtime/runtimeConfig.ts";

const initial = getNudgeUiRuntimeConfig();
let controller: ReturnType<typeof startWorkspaceController> | undefined;
const change = (value: string): ElementChangeRecord => ({
  cid: "Heading", file: "Heading.tsx", line: 1, selector: "h1", property: "color",
  oldToken: null, newToken: null, rawValue: value, source: { file: "Heading.tsx", line: 1, component: "Heading" },
});
beforeEach(() => {
  document.documentElement.setAttribute("data-nudge-ui-editor", "");
  configureNudgeUiRuntime({ ...initial, demo: true });
  resetDrafts();
  hydrateCanvasStore([], { x: 0, y: 0, zoom: 1 });
});
afterEach(() => {
  controller?.dispose(); controller = undefined;
  resetDrafts();
  document.documentElement.removeAttribute("data-nudge-ui-editor");
  configureNudgeUiRuntime(initial);
  vi.restoreAllMocks();
});

const page = (path: string) => window.location.origin + path;
const open = (path: string) => activateIframeWorkspace(page(path), { width: 800, height: 600 })!;

it("shares one list of changes across breakpoints and pages, and remembers where each was made", () => {
  const first = open("/playground");
  loadDrafts("pages", { persistent: false });
  activateDraftForCard(first.id);
  appendChanges([change("red")]);
  const linked = addLinkedFrame(first.id)!;
  const other = open("/examples");
  activateDraftForCard(other.id);
  expect(getActiveDraftChanges().changes).toMatchObject([{ rawValue: "red", page: page("/playground") }]);
  appendChanges([{ ...change("4px"), property: "gap" }]);
  for (const card of [first, linked, other]) {
    expect(getDraftContentsForCard(card.id)?.changes).toMatchObject([
      { property: "color", page: page("/playground") },
      { property: "gap", page: page("/examples") },
    ]);
  }
});

it("names the page of the latest edit when another page changes the same property", () => {
  const first = open("/playground");
  loadDrafts("pages", { persistent: false });
  activateDraftForCard(first.id);
  appendChanges([change("red")]);
  activateDraftForCard(open("/examples").id);
  appendChanges([change("blue")]);
  expect(getActiveDraftChanges().changes).toMatchObject([{ rawValue: "blue", page: page("/examples") }]);
});

it("retains sent changes when their only frame navigates elsewhere", async () => {
  const first = open("/playground");
  controller = startWorkspaceController();
  appendChanges([change("red")]);
  const handoff = { owner: captureHandoffOwner(first.id), changes: [...getActiveDraftChanges().changes], structuralChanges: [] };
  updateCardUrl(first.id, page("/examples"));
  expect(await verifyAndReconcileHandoff(handoff)).toBe(0);
  expect(getDraftContentsForCard(first.id)?.changes).toMatchObject([{ rawValue: "red" }]);
});

it("uses query values as page identity while ignoring hashes and the editor parameter", () => {
  expect(pageRoute("http://localhost/examples?b=2&a=1&nudge-ui=editor#section"))
    .toBe(pageRoute("http://localhost/examples?a=1&b=2"));
  expect(pageRoute("http://localhost/examples?a=1")).not.toBe(pageRoute("http://localhost/examples?a=2"));
});

it("undoes and redoes another page's edit without navigating the frame back", () => {
  const first = open("/playground");
  controller = startWorkspaceController();
  appendChanges([change("red")]);
  updateCardUrl(first.id, page("/examples"));
  expect(undo()).toBe(true);
  expect(getDraftContentsForCard(first.id)?.changes).toHaveLength(0);
  expect(redo()).toBe(true);
  expect(getDraftContentsForCard(first.id)?.changes).toMatchObject([{ rawValue: "red" }]);
  expect(getCanvasCards()).toHaveLength(1);
  expect(getCanvasCards()[0]!.content).toEqual({ kind: "route", url: page("/examples") });
});

it("applies undo when the frame the edit was made in is gone", () => {
  const first = open("/playground");
  const other = open("/examples");
  selectCard(first.id);
  controller = startWorkspaceController();
  appendChanges([change("red")]);
  removeCanvasCard(first.id);
  expect(undo()).toBe(true);
  expect(getDraftContentsForCard(other.id)?.changes).toHaveLength(0);
  expect(getCanvasCards()[0]!.content).toMatchObject({ url: page("/examples") });
});
