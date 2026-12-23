// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ElementChangeRecord } from "../changes/types.ts";
import { compileDraftProjection } from "./draftProjection.ts";
import { applyRendererProjection } from "../canvas/rendererStylesheet.ts";
import { readPageWithout } from "./pageWithout.ts";

const edit: ElementChangeRecord = {
  cid: "Card", file: "src/Card.tsx", line: 4, selector: '[data-cid="Card"]', property: "color",
  oldToken: null, newToken: null, oldRawValue: "rgb(0, 0, 0)", rawValue: "rgb(255, 0, 0)",
  source: { file: "src/Card.tsx", line: 4, component: "Card" },
};
const edited = { revision: 1, changes: [edit], structuralChanges: [] };
const untouched = { revision: 1, changes: [], structuralChanges: [] };
const color = (): string => getComputedStyle(document.querySelector("[data-cid]")!).color;

beforeEach(() => {
  document.head.replaceChildren();
  document.body.innerHTML = '<div data-cid="Card">Card</div>';
  applyRendererProjection(compileDraftProjection(edited));
});

afterEach(() => {
  Reflect.deleteProperty(document, "getAnimations");
});

it("shows the page without an edit and puts it back, also when reading fails", () => {
  expect(color()).toBe("rgb(255, 0, 0)");
  expect(readPageWithout(untouched, edited, color)).not.toBe("rgb(255, 0, 0)");
  expect(color()).toBe("rgb(255, 0, 0)");
  expect(() => readPageWithout(untouched, edited, () => { throw new Error("no"); })).toThrow("no");
  expect(color()).toBe("rgb(255, 0, 0)");
});

it("ends the transitions it causes, and no others", () => {
  const animation = (kind: object): { cancel: ReturnType<typeof vi.fn> } => ({ cancel: vi.fn(), ...kind });
  const running = animation({ transitionProperty: "opacity" });
  const leaving = animation({ transitionProperty: "color" });
  const returning = animation({ transitionProperty: "color" });
  const keyframes = animation({ animationName: "spin" });
  const lists = [[running], [running, leaving, keyframes], [running, returning, keyframes]];
  Object.defineProperty(document, "getAnimations", { configurable: true, value: () => lists.shift() });

  readPageWithout(untouched, edited, () => {
    expect(leaving.cancel).toHaveBeenCalledTimes(1);
    expect(returning.cancel).not.toHaveBeenCalled();
  });
  expect(returning.cancel).toHaveBeenCalledTimes(1);
  expect(running.cancel).not.toHaveBeenCalled();
  expect(keyframes.cancel).not.toHaveBeenCalled();
});

it("keeps the scroll positions of a page that is shorter without the edit", () => {
  const card = document.querySelector<HTMLElement>("[data-cid]")!;
  const scrollTo = vi.fn();
  card.scrollTo = scrollTo;
  card.scrollTop = 300;
  readPageWithout(untouched, edited, () => { card.scrollTop = 120; });
  expect(scrollTo).toHaveBeenCalledWith({ left: 0, top: 300, behavior: "instant" });
});
