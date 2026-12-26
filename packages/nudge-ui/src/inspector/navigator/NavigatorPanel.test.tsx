// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import type { FlowDefinition } from "../../transport/flows.ts";
import { FramesView } from "./NavigatorPanel.tsx";
import { addCanvasCard, addCanvasIteration, getActivePage, hydrateCanvasStore, type CanvasCard } from "../canvas/canvasStore.ts";
import { resetCollapsed } from "./collapseStore.ts";

const checkout: FlowDefinition = {
  version: 1,
  id: "checkout",
  title: "Checkout",
  states: [{ id: "cart", label: "Cart", route: "/cart" }],
  edges: [],
};

vi.mock("../flows/flowsStore.ts", async (original) => ({
  ...await original<typeof import("../flows/flowsStore.ts")>(),
  useFlows: () => ({ load: "ready", flows: [checkout], errors: [], status: [], replaying: new Set() }),
  flowStatusFor: () => undefined,
}));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("FramesView", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(createElement(FramesView)));
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    act(() => resetCollapsed());
    hydrateCanvasStore([], { x: 0, y: 0, zoom: 1 });
  });

  const controlled = (toggle: HTMLElement): HTMLElement => {
    const element = host.ownerDocument.getElementById(toggle.getAttribute("aria-controls") ?? "");
    if (!element) throw new Error("Missing the toggled region");
    return element;
  };

  const query = (selector: string): HTMLElement => {
    const element = host.querySelector<HTMLElement>(selector);
    if (!element) throw new Error(`Missing ${selector}`);
    return element;
  };

  it.each(["pages", "layers"])("folds the %s section from its title", (id) => {
    const toggle = query(`[data-test="navigator-section-toggle-${id}"]`);
    const body = controlled(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(body.hidden).toBe(false);

    act(() => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(body.hidden).toBe(true);

    act(() => toggle.click());
    expect(body.hidden).toBe(false);
  });

  it("keeps a folded section folded when the view mounts again", () => {
    act(() => query('[data-test="navigator-section-toggle-layers"]').click());
    act(() => root.unmount());
    root = createRoot(host);
    act(() => root.render(createElement(FramesView)));
    expect(query('[data-test="navigator-section-toggle-layers"]').getAttribute("aria-expanded")).toBe("false");
  });

  const pageRow = (page: string): HTMLElement => query(`[data-test="navigator-page"][data-page="${page}"]`);
  const button = (row: HTMLElement, name: string): HTMLElement => {
    const element = row.querySelector<HTMLElement>(`[data-test="${name}"]`);
    if (!element) throw new Error(`Missing ${name}`);
    return element;
  };

  it("starts each flow folded and shows its states from its arrow", () => {
    const row = pageRow("flow:checkout");
    const states = () => row.querySelector('[data-test="flows-state"]');
    expect(states()).toBeNull();
    act(() => button(row, "navigator-page-expander").click());
    expect(states()).not.toBeNull();
    act(() => button(row, "navigator-page-expander").click());
    expect(states()).toBeNull();
  });

  it("opens the page of a flow and of a design", () => {
    let app!: CanvasCard;
    act(() => {
      app = addCanvasCard(`${window.location.origin}/first`);
      addCanvasIteration(app.id, "artifact-1");
    });
    act(() => button(pageRow("flow:checkout"), "navigator-page-open").click());
    expect(getActivePage()).toBe("flow:checkout");
    act(() => button(pageRow("design:artifact-1"), "navigator-page-open").click());
    expect(getActivePage()).toBe("design:artifact-1");
    expect(pageRow("design:artifact-1").querySelectorAll('[data-test="navigator-frame"]')).toHaveLength(2);
  });

  it("removes a design without its file, and deletes the file only once that is confirmed", async () => {
    const request = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", request);
    const deleted = (): boolean => request.mock.calls.some(([, init]) => init?.method === "DELETE");
    let app!: CanvasCard;
    act(() => {
      app = addCanvasCard(`${window.location.origin}/first`);
      addCanvasIteration(app.id, "artifact-1");
    });
    act(() => button(pageRow("design:artifact-1"), "navigator-page-remove").click());
    expect(host.querySelector('[data-page="design:artifact-1"]')).toBeNull();
    expect(deleted()).toBe(false);

    act(() => { addCanvasIteration(app.id, "artifact-1"); });
    act(() => button(pageRow("design:artifact-1"), "navigator-page-delete").click());
    expect(deleted()).toBe(false);
    await act(async () => button(pageRow("design:artifact-1"), "navigator-page-delete-confirm").click());
    expect(deleted()).toBe(true);
    expect(host.querySelector('[data-page="design:artifact-1"]')).toBeNull();
    vi.unstubAllGlobals();
  });
});
