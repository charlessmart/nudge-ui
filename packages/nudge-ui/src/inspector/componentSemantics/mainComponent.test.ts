// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import { buildManagedStyleRules } from "../changes/managedStyleProjection.ts";
import type { ElementChangeRecord } from "../changes/types.ts";
import { clearActiveDraft, getChangesList, undo } from "../drafts/store.ts";
import { resetRenderedInstanceState } from "../projection/renderedInstance.ts";
import { componentSiteSelector } from "../selection/sourceSite.ts";
import { unlinkElement } from "../selection/editScope.ts";
import { clearSessionUndoHistory } from "../workspace/timeline.ts";
import { setStyle } from "../tokens/editActions.ts";
import { editsToThisUse, pushToMainComponent } from "./mainComponent.ts";
import type { ComponentContract } from "./types.ts";

const DEFINITION = "src/ui/button.tsx:57:6";
const BUTTON: ComponentContract = { componentId: "src/ui/button#Button", name: "Button", file: "src/ui/button.tsx", props: [], provenance: "typescript" };

function button(src: string, text: string): HTMLElement {
  const element = document.createElement("button");
  element.dataset.cid = "Button";
  element.dataset.src = src;
  element.dataset.nudgeDef = DEFINITION;
  element.textContent = text;
  document.body.append(element);
  return element;
}

const shown = () => buildManagedStyleRules(getChangesList()).map(({ selector, declarations }) => [selector, declarations]);

beforeEach(() => {
  document.body.innerHTML = "";
  clearActiveDraft();
  resetRenderedInstanceState();
  clearSessionUndoHistory();
});

it("makes the edits to one use edits to the component, as one step", () => {
  const save = button("src/App.tsx:4:7", "Save");
  const cancel = button("src/App.tsx:5:7", "Cancel");
  setStyle(save, "padding-top", "20px");
  setStyle(save, "color", "red");
  setStyle(cancel, "color", "blue");
  expect(editsToThisUse(save, getChangesList())).toHaveLength(2);

  expect(pushToMainComponent(save, BUTTON, null)).toBe(true);
  expect(editsToThisUse(save, getChangesList())).toEqual([]);
  expect(shown()).toEqual([
    [componentSiteSelector(DEFINITION), { "padding-top": "20px" }],
    [componentSiteSelector(DEFINITION), { color: "red" }],
    ['[data-cid="Button"][data-src="src/App.tsx:5:7"]', { color: "blue" }],
  ]);
  const pushed = getChangesList().find((change): change is ElementChangeRecord => change.property === "padding-top")!;
  expect(pushed).toMatchObject({ file: "src/ui/button.tsx", line: 57, column: 6, source: { component: "Button" }, pushedFrom: "src/App.tsx:4:7" });
  expect(pushed.page).toBeUndefined();
  expect(pushToMainComponent(save, BUTTON, null)).toBe(false);

  undo();
  expect(editsToThisUse(save, getChangesList())).toHaveLength(2);
});

it("replaces what the component had, and can stay with one variant of it", () => {
  const save = button("src/App.tsx:4:7", "Save");
  setStyle(save, "padding-top", "20px");
  pushToMainComponent(save, BUTTON, null);
  setStyle(save, "padding-top", "24px");
  pushToMainComponent(save, BUTTON, null);
  setStyle(save, "padding-top", "30px");
  pushToMainComponent(save, BUTTON, { componentName: "Button", props: { variant: "primary" } });

  expect(shown()).toEqual([
    [componentSiteSelector(DEFINITION), { "padding-top": "24px" }],
    [expect.stringContaining('~="Button.variant=primary"'), { "padding-top": "30px" }],
  ]);
});

it("takes the edits to one copy of a repeated element", () => {
  const [first] = [button("src/List.tsx:4:7", "One"), button("src/List.tsx:4:7", "Two")];
  unlinkElement(first!);
  setStyle(first!, "color", "red");
  expect(pushToMainComponent(first!, BUTTON, null)).toBe(true);
  expect(shown()).toEqual([[componentSiteSelector(DEFINITION), { color: "red" }]]);
});

it("has nothing to push from a component that does not pass its props on", () => {
  const save = button("src/ui/button.tsx:57:6", "Save");
  delete save.dataset.nudgeDef;
  setStyle(save, "color", "red");
  expect(editsToThisUse(save, getChangesList())).toEqual([]);
});
