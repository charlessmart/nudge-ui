// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { getSelectedElements, setSelectedElement } from "../selection/selectionStore.ts";
import { resolveSelectionFromElement } from "../selection/resolveSelection.ts";
import { installLazyRuntimeIdentity } from "../runtime/staticHtmlRuntimeIdentity.ts";
import { LayerTree } from "./LayerTree.tsx";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("LayerTree", () => {
  let host: HTMLDivElement;
  let root: Root;
  let frame: HTMLIFrameElement;
  let page: Document;
  const scrollIntoView = vi.fn();

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    // The page lives in its own document, as a Canvas frame does, so the tree never lists its own rows.
    frame = document.createElement("iframe");
    document.body.appendChild(frame);
    page = frame.contentDocument!;
    page.body.innerHTML = `
      <section data-cid="Section" data-src="page.tsx:1:1">
        <button id="first" data-cid="First" data-src="page.tsx:2:1">First</button>
        <button id="second" data-cid="Second" data-src="page.tsx:3:1">Second</button>
      </section>`;
    scrollIntoView.mockClear();
    Element.prototype.scrollIntoView = scrollIntoView;
  });

  afterEach(() => {
    act(() => setSelectedElement(null));
    act(() => root.unmount());
    host.remove();
    frame.remove();
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  const select = (id: string): void => {
    act(() => setSelectedElement(resolveSelectionFromElement(page.getElementById(id)!)));
  };
  const render = (): void => {
    act(() => root.render(createElement(LayerTree, { doc: page })));
  };

  it("keeps its scroll position when it opens with an existing selection", () => {
    select("first");
    render();

    expect(host.querySelector('[data-test="layer-tree-item"][data-current="true"]')).not.toBeNull();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("scrolls to a new selection once, and not when a layer is opened or closed", () => {
    render();
    select("second");

    const current = host.querySelector('[data-test="layer-tree-item"][data-current="true"]');
    expect(current?.textContent).toContain("button#second");
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.instances[0]).toBe(current);
    // An off-screen row lands mid-panel rather than at its bottom edge.
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "center", inline: "nearest" });

    const expander = (): HTMLButtonElement => host.querySelector<HTMLButtonElement>('[data-test="layer-tree-expander"]')!;
    act(() => expander().click());
    act(() => expander().click());
    expect(expander().getAttribute("aria-expanded")).toBe("true");
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("lists an untagged child of a lazily identified page once its layer opens", () => {
    page.body.innerHTML = `
      <section data-cid="Section" data-src="page.tsx:1:1">
        <div class="copy"><h3>iPad</h3></div>
      </section>`;
    const stop = installLazyRuntimeIdentity(page);
    try {
      render();
      const expanders = (): HTMLButtonElement[] =>
        Array.from(host.querySelectorAll<HTMLButtonElement>('[data-test="layer-tree-expander"]'));
      expect(host.textContent).not.toContain("div.copy");
      expect(expanders()).toHaveLength(1);

      act(() => expanders()[0]!.click());
      expect(host.textContent).toContain("div.copy");

      // The new row earns its own control, even though its child still has no identity.
      expect(expanders()).toHaveLength(2);
      act(() => expanders()[1]!.click());
      expect(host.textContent).toContain("h3");
    } finally {
      stop();
    }
  });

  it("shift-clicks layers into one selection and a plain click selects one again", () => {
    select("first");
    render();
    const item = (label: string): HTMLButtonElement => {
      const match = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-test="layer-tree-item"]'))
        .find((button) => button.textContent?.includes(label));
      if (!match) throw new Error(`Missing layer ${label}`);
      return match;
    };
    const shiftClick = (label: string): void => {
      act(() => {
        item(label).dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
      });
    };

    shiftClick("button#second");
    expect(getSelectedElements().map((element) => element.cid)).toEqual(["First", "Second"]);
    expect(item("button#first").getAttribute("data-selected")).toBe("true");
    expect(item("button#second").getAttribute("data-selected")).toBe("true");
    expect(item("button#second").getAttribute("data-current")).toBe("true");
    expect(item("button#first").getAttribute("data-current")).toBeNull();

    shiftClick("button#second");
    expect(getSelectedElements().map((element) => element.cid)).toEqual(["First"]);
    expect(item("button#first").getAttribute("data-current")).toBe("true");
    expect(item("button#second").getAttribute("data-selected")).toBeNull();

    shiftClick("button#second");
    act(() => item("button#first").click());
    expect(getSelectedElements().map((element) => element.cid)).toEqual(["First"]);
    expect(item("button#second").getAttribute("data-selected")).toBeNull();

    // Shift-clicking an open section adds it to the selection without collapsing it.
    shiftClick("section");
    expect(host.querySelector('[data-test="layer-tree-expander"]')?.getAttribute("aria-expanded")).toBe("true");
  });

  it("offers no control for children a build-time identified page never tagged", () => {
    page.body.innerHTML = `
      <section data-cid="Section" data-src="page.tsx:1:1">
        <div class="copy">iPad</div>
      </section>`;
    render();

    expect(host.textContent).toContain("section");
    expect(host.textContent).not.toContain("div.copy");
    expect(host.querySelector('[data-test="layer-tree-expander"]')).toBeNull();
  });
});
