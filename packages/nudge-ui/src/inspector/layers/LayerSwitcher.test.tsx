// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NAVIGATOR_CHILD_LIMIT } from "../selection/hierarchy.ts";
import { getSelectedElement, setSelectedElement } from "../selection/selectionStore.ts";
import { PAGE_TARGET_CID } from "../selection/pageTarget.ts";
import { LayerSwitcher } from "./LayerSwitcher.tsx";
import { getHoveredLayer } from "./layerHoverStore.ts";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("LayerSwitcher", () => {
  let host: HTMLDivElement;
  let root: Root;
  let frame: HTMLIFrameElement;
  let page: Document;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    frame = document.createElement("iframe");
    document.body.append(frame);
    page = frame.contentDocument!;
    page.body.innerHTML = `
      <main data-cid="Main" data-src="page.tsx:1:1">
        <section data-cid="Section" data-src="page.tsx:2:1">
          <button id="save" data-cid="Save" data-src="page.tsx:3:1"><span data-cid="Text" data-src="page.tsx:4:1"><em data-cid="Em" data-src="page.tsx:5:1">Save</em></span></button>
        </section>
      </main>`;
  });

  afterEach(() => {
    act(() => root.unmount());
    act(() => setSelectedElement(null));
    host.remove();
    frame.remove();
  });

  const rows = (): HTMLButtonElement[] =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('[data-test="layer-switcher-item"]'));
  const labels = (): (string | null)[] => rows().map((row) => row.textContent);
  const show = (element: HTMLElement): void => act(() => root.render(createElement(LayerSwitcher, { element })));
  const open = async (element: HTMLElement): Promise<void> => {
    show(element);
    await act(async () => host.querySelector<HTMLButtonElement>('[data-test="layer-switcher"]')!.click());
  };

  it("lists every ancestor, the selection and its children, and opens nested layers", async () => {
    await open(page.getElementById("save")!);
    expect(labels()).toEqual(["body", "main", "section", "button#save", "span"]);
    expect(rows().filter((row) => row.dataset.current).map((row) => row.textContent)).toEqual(["button#save"]);

    act(() => document.querySelector<HTMLButtonElement>('[data-test="layer-switcher-expander"]')!.click());
    expect(labels()).toEqual(["body", "main", "section", "button#save", "span", "em"]);
  });

  it("outlines the hovered layer, then selects it and closes", async () => {
    await open(page.getElementById("save")!);
    const section = page.querySelector("section")!;
    act(() => void rows()[2]!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(getHoveredLayer()).toBe(section);

    await act(async () => rows()[2]!.click());
    expect(getSelectedElement()?.domElement).toBe(section);
    expect(rows()).toEqual([]);
    expect(getHoveredLayer()).toBeNull();
  });

  it("reaches the page itself", async () => {
    await open(page.getElementById("save")!);
    await act(async () => rows()[0]!.click());
    expect(getSelectedElement()?.cid).toBe(PAGE_TARGET_CID);

    await open(page.body);
    expect(labels()).toEqual(["body", "main"]);
  });

  it("closes when another element becomes selected", async () => {
    await open(page.getElementById("save")!);
    expect(rows()).not.toEqual([]);
    await act(async () => root.render(createElement(LayerSwitcher, { element: page.querySelector("section")! })));
    expect(rows()).toEqual([]);
  });

  it("shows the nearest four parents of a deep selection until the rest are asked for", async () => {
    await open(page.querySelector("em")!);
    expect(labels()).toEqual(["body", "main", "section", "button#save", "span", "em"]);

    const deepest = page.createElement("i");
    deepest.dataset.cid = "Deepest";
    page.querySelector("em")!.append(deepest);
    await open(deepest);
    const more = document.querySelector<HTMLButtonElement>('[data-test="layer-switcher-more"]')!;
    expect(more.textContent).toBe("2 more");
    expect(labels()).toEqual(["section", "button#save", "span", "em", "i"]);
    const depths = rows().map((row) => row.dataset.depth);
    expect(depths).toEqual(["1", "2", "3", "4", "5"]);

    act(() => more.click());
    expect(labels()).toEqual(["body", "main", "section", "button#save", "span", "em", "i"]);
    expect(rows().map((row) => row.dataset.depth)).toEqual(["0", "0", ...depths]);
    expect(document.activeElement).toBe(rows()[1]);
    expect(document.querySelector('[data-test="layer-switcher-more"]')).toBeNull();
  });

  it("counts the children past the limit", async () => {
    const section = page.querySelector("section")!;
    section.replaceChildren(...Array.from({ length: NAVIGATOR_CHILD_LIMIT + 3 }, (_, index) => {
      const child = page.createElement("p");
      child.dataset.cid = `Child${index}`;
      return child;
    }));
    await open(section);
    expect(document.querySelector('[data-test="layer-switcher-popover"]')?.textContent).toContain("+3 more");
  });
});
