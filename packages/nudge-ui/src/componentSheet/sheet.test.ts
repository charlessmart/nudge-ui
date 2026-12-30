// @vitest-environment jsdom
import { act, createElement, Fragment, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ComponentContract } from "../inspector/componentSemantics/types.ts";
import { startInteractionStatePreview } from "../inspector/shell/interactionStatePreview.ts";
import { mountComponentSheet } from "./sheet.tsx";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const button: ComponentContract = {
  componentId: "src/Button#Button",
  name: "Button",
  file: "src/Button.tsx",
  provenance: "typescript",
  props: [],
};

const pause = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });

let unmount: (() => void) | null = null;

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Object.defineProperty(document, "adoptedStyleSheets", { configurable: true, value: [] });
  // jsdom leaves out the owner that browsers give each sheet.
  Object.defineProperty(document, "styleSheets", {
    configurable: true,
    get: () => [...document.querySelectorAll("style")].map((style) => Object.assign(style.sheet!, { ownerNode: style })),
  });
  document.head.append(Object.assign(document.createElement("style"), {
    textContent: ".button { color: red } .button:hover { color: blue }",
  }));
});

afterEach(() => {
  act(() => unmount?.());
  unmount = null;
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "adoptedStyleSheets");
  Reflect.deleteProperty(document, "styleSheets");
  document.head.replaceChildren();
  document.body.replaceChildren();
});

it("shows a component's states when the project's wrapper loads after its styles", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  let finishWrapper: (wrapper: unknown) => void = () => {};
  const wrapper = new Promise<unknown>((resolve) => { finishWrapper = resolve; });
  const states = () => new Set([...container.querySelectorAll("[data-nudge-ui-sheet-state]")]
    .map((cell) => cell.getAttribute("data-nudge-ui-sheet-state")));

  await act(async () => {
    unmount = mountComponentSheet({
      contracts: [button],
      loaders: { [button.componentId]: async () => () => createElement("button", { className: "button" }) },
      componentId: button.componentId,
      sheetWrapper: { file: "nudge.sheet.tsx", load: () => wrapper },
      container,
    });
  });
  await pause();
  expect(states()).toEqual(new Set());

  await act(async () => finishWrapper(({ children }: { children?: ReactNode }) => createElement(Fragment, null, children)));
  expect(states()).toEqual(new Set(["base", "hover"]));
});

it("does not copy the preview of a selected state, which would double on every selection", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  await act(async () => {
    unmount = mountComponentSheet({
      contracts: [button],
      loaders: { [button.componentId]: async () => () => createElement("button", { className: "button" }) },
      componentId: button.componentId,
      container,
    });
  });
  await pause();
  const stateCss = () => document.querySelector('style[data-nudge-ui="sheet-states"]')?.textContent;
  const before = stateCss();
  expect(before).toContain(".button");

  const cell = container.querySelector<HTMLElement>('[data-nudge-ui-sheet-state="hover"] .button')!;
  for (const state of ["hover", "active", "hover"] as const) {
    const stop = startInteractionStatePreview(cell, state);
    // Any other style change makes the sheet read every stylesheet again.
    document.head.append(document.createElement("style"));
    await pause();
    expect(stateCss()).toBe(before);
    stop();
  }
});

it("replaces the grid with a centred message only while no cell renders", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const mount = (component: () => ReactNode) => act(async () => {
    unmount = mountComponentSheet({
      contracts: [button],
      loaders: { [button.componentId]: async () => component },
      componentId: button.componentId,
      sheetWrapper: { file: "nudge.sheet.tsx", load: null },
      container,
    });
  });
  const empty = () => container.querySelector('[data-test="sheet-empty"]');
  const grid = () => container.querySelector<HTMLElement>(".nudge-sheet-grid")!;
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

  await mount(() => { throw new Error("no settings"); });
  await pause();
  expect(empty()?.textContent).toContain("This component can't render on its own.");
  expect(empty()?.querySelector(".nudge-sheet-button")?.shadowRoot?.querySelector("button")?.textContent).toBe("Copy setup prompt");
  expect(grid().style.display).toBe("none");
  consoleError.mockRestore();

  await mount(() => createElement("button", { className: "button" }));
  await pause();
  expect(empty()).toBeNull();
  expect(grid().style.display).toBe("");
});
