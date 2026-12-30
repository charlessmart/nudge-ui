// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ElementChangeRecord } from "../changes/types.ts";
import { hydrateCanvasStore } from "./canvasStore.ts";
import { registerCardFrame, unregisterCardFrame } from "./projection.ts";
import { StaleChangeIndicator } from "./StaleChangeIndicator.tsx";

vi.mock("../changes/previewDiagnostics.ts", async (importOriginal) => ({
  ...await importOriginal<typeof import("../changes/previewDiagnostics.ts")>(),
  getAnyPreviewDiagnostic: () => ({ result: { requestedValue: "red", computedValue: "", status: "conflict", reason: "target-missing" } }),
}));

const origin = window.location.origin;
const change = (page?: string): ElementChangeRecord => ({
  cid: "Card", file: "src/Card.tsx", line: 4, selector: '[data-cid="Card"]', property: "color",
  oldToken: null, newToken: null, oldRawValue: "black", rawValue: "red",
  source: { file: "src/Card.tsx", line: 4, component: "Card" }, ...(page === undefined ? {} : { page }),
});
const label = (page?: string): string => renderToStaticMarkup(<StaleChangeIndicator change={change(page)} />);

function answer(cardId: string): void {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  registerCardFrame(cardId, frame);
}

beforeEach(() => {
  hydrateCanvasStore(["/one", "/two"].map((path, index) => (
    { id: `card-${index + 1}`, content: { kind: "route" as const, url: origin + path }, title: null, x: index * 5_000, y: 0, width: 900, height: 700 }
  )), { x: 0, y: 0, zoom: 1 }, "card-1", "canvas");
});

afterEach(() => {
  unregisterCardFrame("card-1");
  unregisterCardFrame("card-2");
  hydrateCanvasStore([], { x: 0, y: 0, zoom: 1 });
  document.body.replaceChildren();
});

it("does not call an edit stale while the page it was made on has not loaded", () => {
  answer("card-1");
  expect(label(`${origin}/two`)).toBe("");
  expect(label(), "An older edit does not know its page").toBe("");
  answer("card-2");
  expect(label(`${origin}/two`)).toContain("stale-missing");
  expect(label()).toContain("stale-missing");
});

it("says so when the page of an edit is not on the canvas", () => {
  answer("card-1");
  expect(label(`${origin}/three`)).toContain("stale-other-page");
});
