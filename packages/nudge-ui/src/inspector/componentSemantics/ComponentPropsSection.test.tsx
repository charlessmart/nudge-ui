// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { componentContracts } from "virtual:nudge-ui-components";
import type { SelectedElement } from "../selection/selectionStore.ts";
import { getChangesList, resetDrafts, undo } from "../drafts/store.ts";
import { registerComponentRuntimeAdapter } from "./adapterRegistry.ts";
import { ComponentPropsSection } from "./ComponentPropsSection.tsx";
import type { ComponentPropContract, RuntimeComponentTarget } from "./types.ts";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const number = (name: string, more: Partial<ComponentPropContract> = {}): ComponentPropContract =>
  ({ name, control: "number", options: [], optional: true, ...more });

function selection(props: Record<string, unknown>, contract: ComponentPropContract[]): SelectedElement {
  componentContracts.splice(0, Infinity, { componentId: "src/Signal#Signal", name: "Signal", file: "src/Signal.tsx", provenance: "typescript", props: contract });
  const target: RuntimeComponentTarget = {
    framework: "react",
    meta: { callsiteId: "src/App.tsx:1:1", componentId: "src/Signal#Signal", componentName: "Signal", file: "src/App.tsx", line: 1, column: 1, authoredProps: {} },
    props,
  };
  return { componentTargets: [target] } as unknown as SelectedElement;
}

describe("ComponentPropsSection", () => {
  let host: HTMLDivElement;
  let root: Root;
  const render = (props: Record<string, unknown>, contract: ComponentPropContract[]): void =>
    act(() => root.render(createElement(ComponentPropsSection, { selected: selection(props, contract) })));
  const input = (name: string): HTMLInputElement => host.querySelector<HTMLInputElement>(`[data-test="component-prop-${name}"]`)!;
  const slider = (name: string): HTMLElement | null => host.querySelector<HTMLElement>(`[data-test="component-prop-slider-${name}"]`);
  const press = (element: HTMLElement, key: string, shiftKey = false): void =>
    act(() => { element.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true })); });
  const type = (element: HTMLInputElement, value: string): void => {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    });
    press(element, "Enter");
  };
  const values = (): unknown[] => getChangesList().map((change) => ("after" in change ? change.after : null));

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    componentContracts.length = 0;
    act(() => resetDrafts());
  });

  it("gives a number with a range a slider, and one without only a field that goes below zero", () => {
    render({ velocity: 100, offset: 0 }, [number("velocity", { min: 0, max: 300 }), number("offset")]);
    expect(slider("velocity")!.getAttribute("aria-valuemax")).toBe("300");
    expect(slider("offset")).toBeNull();
    press(input("offset"), "ArrowDown");
    expect(values()).toEqual([-1]);
    expect(input("offset").value).toBe("-1");
    type(input("velocity"), "900");
    expect(input("velocity").value).toBe("300");
    type(input("velocity"), "fast");
    expect(input("velocity").value).toBe("300");
  });

  it("undoes a whole drag at once", () => {
    render({ velocity: 100 }, [number("velocity", { min: 0, max: 300 })]);
    const track = slider("velocity")!;
    track.getBoundingClientRect = () => ({ left: 0, width: 300 }) as DOMRect;
    track.setPointerCapture = () => undefined;
    track.hasPointerCapture = () => true;
    const pointer = (name: string, clientX: number): void =>
      act(() => { track.dispatchEvent(new MouseEvent(name, { clientX, button: 0, bubbles: true })); });
    pointer("pointerdown", 110);
    pointer("pointermove", 150);
    pointer("pointermove", 200);
    pointer("pointerup", 200);
    expect(values()).toEqual([200]);
    act(() => { undo(); });
    expect(values()).toEqual([]);
  });

  it("shows what a prop that is not passed falls back to, and drops the change once it is back there", () => {
    render({}, [
      number("spread", { defaultValue: 1 }),
      { name: "beads", control: "boolean", options: [false, true], optional: true, defaultValue: true },
      { name: "unknown", control: "boolean", options: [false, true], optional: true },
    ]);
    expect(input("spread").value).toBe("1");
    expect(host.querySelectorAll('[data-test="component-prop"]')).toHaveLength(2);
    press(input("spread"), "ArrowUp");
    expect(getChangesList()).toMatchObject([{ property: "spread", before: { kind: "default" }, after: 2 }]);
    press(input("spread"), "ArrowDown");
    expect(getChangesList()).toEqual([]);
  });

  it("shows the props of a component around a library's when the library's has none to show, but not those of a layout around both", () => {
    const size: ComponentPropContract = { name: "size", control: "select", options: ["sm", "lg"], optional: true, defaultValue: "sm" };
    const wrap: ComponentPropContract = { name: "wrap", control: "boolean", options: [false, true], optional: true, defaultValue: false };
    const native: ComponentPropContract = { name: "nativeButton", control: "boolean", options: [false, true], optional: true };
    const used = (componentId: string, callsiteId: string, props: ComponentPropContract[]): RuntimeComponentTarget => {
      componentContracts.push({ componentId, name: "Button", file: componentId.split("#")[0]!, provenance: "typescript", props });
      return { framework: "react", meta: { callsiteId, componentId, componentName: "Button", file: "src/App.tsx", line: 1, column: 1, authoredProps: {} }, props: {} };
    };
    const inner = used("library/button#Button", "src/Button.tsx:4:1", [native]);
    const ours = used("src/Button#Button", "src/App.tsx:2:1", [size]);
    const layout = used("src/Row#Row", "src/App.tsx:1:1", [wrap]);
    const drawing = (...targets: RuntimeComponentTarget[]): (() => void) => registerComponentRuntimeAdapter({
      framework: "react",
      inspect: () => [],
      replaceOverrides: () => undefined,
      rootInvocations: () => targets.map(({ meta: { callsiteId, componentName } }) => ({ callsiteId, componentName })),
    });
    const show = (componentTargets: RuntimeComponentTarget[]): (string | null)[] => {
      const selected = { domElement: document.createElement("button"), componentTargets } as unknown as SelectedElement;
      act(() => root.render(createElement(ComponentPropsSection, { selected })));
      return [...host.querySelectorAll('[data-test="component-prop"]')].map((field) => field.getAttribute("data-property") ?? field.textContent);
    };

    let unregister = drawing(inner, ours);
    expect(show([inner, ours, layout])).toHaveLength(1);
    expect(host.querySelector('[data-test="component-prop-size"]')).not.toBeNull();
    unregister();

    unregister = drawing(inner);
    expect(show([inner, layout])).toEqual([]);
    unregister();
  });
});
