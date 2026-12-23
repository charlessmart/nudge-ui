// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findWrapperElement } from "../changes/wrapperIdentity.ts";
import { resetDrafts } from "../drafts/store.ts";
import { DELETE_PREVIEW_ATTR } from "./deletePreview.ts";
import {
  createStructuralMove,
  createStructuralUnwrap,
  createStructuralWrap,
  getStructuralProjectionReports,
  releaseDocumentProjection,
  resetStructuralDeleteProjection,
  revertStructuralChange,
} from "./structuralProjection.ts";

const OVERRIDDEN = ["removeChild", "insertBefore", "appendChild", "replaceChild", "moveBefore"];

interface View {
  items: readonly string[];
  title: string;
  list: boolean;
}

function App({ items, title, list }: View) {
  const at = (line: number) => ({ "data-cid": "App", "data-src": `src/App.tsx:${line}:5` });
  return (
    <main {...at(1)}>
      <section {...at(2)}>
        <h1 {...at(3)}>{title}</h1>
        {list && (
          <div {...at(4)} id="list">
            {items.map((item) => <article key={item} {...at(item.charCodeAt(0))} id={item}>{`Item ${item}`}</article>)}
          </div>
        )}
        <footer {...at(5)}>Footer</footer>
      </section>
      <aside {...at(6)} id="aside"><p {...at(7)}>Aside</p></aside>
    </main>
  );
}

const byId = (id: string) => document.getElementById(id)!;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve)); });
const overridesOn = (node: Node) => OVERRIDDEN.filter((name) => Object.hasOwn(node, name));

let container: HTMLElement;
let control: HTMLElement;
let roots: Root[];
let view: View;

/** The control root shows what React expects its DOM to be. */
async function render(next: Partial<View>) {
  view = { ...view, ...next };
  await act(async () => { for (const root of roots) root.render(<App {...view} />); });
  await settle();
}

async function unmount() {
  await act(async () => { for (const root of roots) root.unmount(); });
  await settle();
}

function shownItems(): string[] {
  return Array.from(container.querySelectorAll("article"))
    .filter((element) => !element.closest(`[${DELETE_PREVIEW_ATTR}]`))
    .map((element) => element.id);
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  resetDrafts();
  resetStructuralDeleteProjection();
  document.body.replaceChildren();
  container = document.createElement("div");
  control = document.createElement("div");
  document.body.append(container);
  roots = [createRoot(container), createRoot(control)];
  view = { items: ["a", "b", "c", "d"], title: "Title", list: true };
  await render({});
});

afterEach(async () => {
  await unmount();
  resetStructuralDeleteProjection();
});

const edits: Record<string, () => { id: string } | null> = {
  "wrap of one": () => createStructuralWrap([byId("b")], { id: "edit" }),
  "wrap of two": () => createStructuralWrap([byId("b"), byId("c")], { id: "edit" }),
  "wrap of everything": () => createStructuralWrap(["a", "b", "c", "d"].map(byId), { id: "edit" }),
  "move to another parent": () => createStructuralMove(byId("b"), { parent: byId("aside"), before: null }, "edit"),
  "move within the parent": () => createStructuralMove(byId("b"), { parent: byId("list"), before: null }, "edit"),
  unwrap: () => createStructuralUnwrap(byId("list"), "edit"),
};

const updates: Record<string, () => Promise<void>> = {
  "removes the element": () => render({ items: ["a", "c", "d"] }),
  "removes every element": () => render({ items: [] }),
  "inserts a sibling before it": () => render({ items: ["a", "x", "b", "c", "d"] }),
  "inserts siblings around it": () => render({ items: ["w", "a", "x", "b", "y", "c", "d", "z"] }),
  "reverses the list": () => render({ items: ["d", "c", "b", "a"] }),
  "moves a sibling past it": () => render({ items: ["b", "c", "a", "d"] }),
  "replaces it": () => render({ items: ["a", "x", "c", "d"] }),
  "removes it and draws it again": async () => {
    await render({ items: ["a", "c", "d"] });
    await render({ items: ["a", "b", "c", "d"] });
  },
  "removes the original parent": () => render({ list: false }),
  "removes the original parent and draws it again": async () => {
    await render({ list: false });
    await render({ list: true });
  },
};

describe.each(Object.keys(edits))("after a %s", (edit) => {
  it.each(Object.keys(updates))("React %s", async (update) => {
    expect(edits[edit]!()).not.toBeNull();
    const list = byId("list");
    expect(overridesOn(list)).not.toEqual([]);

    await updates[update]!();
    expect(shownItems().sort()).toEqual(view.list ? [...view.items].sort() : []);
    await render({ title: "Updated" });
    expect(container.querySelector("h1")!.textContent).toBe("Updated");

    revertStructuralChange("edit");
    await settle();
    expect(container.innerHTML).toBe(control.innerHTML);
    expect(overridesOn(list)).toEqual([]);
    await render({ items: ["d", "q", "b"], list: true });
    expect(container.innerHTML).toBe(control.innerHTML);
  });

  it("React unmounts everything", async () => {
    edits[edit]!();
    const list = byId("list");
    await unmount();
    expect(container.innerHTML).toBe("");
    revertStructuralChange("edit");
    expect(container.innerHTML).toBe("");
    expect(overridesOn(list)).toEqual([]);
    roots = [];
  });

  it("releasing the document takes the overrides off", () => {
    const before = container.innerHTML;
    edits[edit]!();
    const list = byId("list");
    releaseDocumentProjection(document);
    expect(overridesOn(list)).toEqual([]);
    expect(container.innerHTML).toBe(before);
  });
});

describe("several edits on one parent", () => {
  it.each(Object.keys(updates))("React %s", async (update) => {
    createStructuralWrap([byId("b"), byId("c")], { id: "outer" });
    createStructuralWrap([byId("b")], { id: "inner" });
    createStructuralMove(byId("d"), { parent: findWrapperElement(document, "outer")!, before: null }, "into");
    createStructuralMove(findWrapperElement(document, "outer")!, { parent: byId("list"), before: byId("a") }, "wrapper-first");
    expect(getStructuralProjectionReports(document).map(({ status }) => status)).toEqual(Array(4).fill("applied"));
    const list = byId("list");

    await updates[update]!();
    expect(shownItems().sort()).toEqual(view.list ? [...view.items].sort() : []);

    for (const id of ["wrapper-first", "into", "inner", "outer"]) revertStructuralChange(id);
    await settle();
    expect(container.innerHTML).toBe(control.innerHTML);
    expect(overridesOn(list)).toEqual([]);
  });
});

describe("edits that keep showing", () => {
  it("wraps the element again after React draws it again", async () => {
    createStructuralWrap([byId("b")], { id: "edit" });
    await render({ items: ["a", "c", "d"] });
    expect(findWrapperElement(document, "edit")).toBeNull();
    await render({ items: ["a", "b", "c", "d"] });
    expect(findWrapperElement(document, "edit")!.innerHTML).toBe(byId("b").outerHTML);
    expect(shownItems()).toEqual(["a", "b", "c", "d"]);
  });

  it("keeps the wrap, in the new order, after React reorders the wrapped elements", async () => {
    createStructuralWrap(["a", "b", "c"].map(byId), { id: "edit" });
    await render({ items: ["b", "a", "c", "d"] });
    expect(Array.from(findWrapperElement(document, "edit")!.children, ({ id }) => id)).toEqual(["b", "a", "c"]);
  });

  it("lifts out what React adds to an unwrapped element", async () => {
    createStructuralUnwrap(byId("list"), "edit");
    await render({ items: ["a", "x", "b", "c", "d"] });
    expect(shownItems()).toEqual(["a", "x", "b", "c", "d"]);
    expect(byId("x").parentElement!.localName).toBe("section");
  });

  it("inserts where a moved element used to be", async () => {
    createStructuralMove(byId("b"), { parent: byId("aside"), before: null }, "edit");
    await render({ items: ["a", "x", "b", "c", "d"] });
    expect(Array.from(byId("list").children, ({ id }) => id)).toEqual(["a", "x", "c", "d"]);
    expect(byId("b").parentElement).toBe(byId("aside"));
  });

  it("puts a moved element back when its destination goes away", async () => {
    const aside = byId("aside");
    createStructuralMove(byId("b"), { parent: aside, before: null }, "edit");
    aside.remove();
    await settle();
    expect(shownItems()).toEqual(["a", "b", "c", "d"]);
  });
});

describe("the overrides", () => {
  it("replace and return a displaced child", () => {
    const list = byId("list");
    const [b, c] = [byId("b"), byId("c")];
    createStructuralWrap([b], { id: "edit" });
    const next = document.createElement("i");
    expect(list.replaceChild(next, b)).toBe(b);
    expect(b.parentNode).toBeNull();
    expect(Array.from(list.children, ({ localName }) => localName)).toEqual(["article", "i", "article", "article"]);
    expect(next.nextSibling).toBe(c);
    list.replaceChild(b, next);
  });

  it("use moveBefore only where the browser has it", () => {
    const list = byId("list");
    createStructuralWrap([byId("b")], { id: "edit" });
    expect(Object.hasOwn(list, "moveBefore")).toBe("moveBefore" in Node.prototype);
  });

  it("leave unrelated calls and their errors alone", () => {
    const list = byId("list");
    createStructuralWrap([byId("b")], { id: "edit" });
    const stranger = document.createElement("i");
    expect(() => list.removeChild(stranger)).toThrow(expect.objectContaining({ name: "NotFoundError" }));
    expect(() => list.insertBefore(stranger, byId("aside"))).toThrow(expect.objectContaining({ name: "NotFoundError" }));
    expect(() => list.insertBefore(container, byId("b"))).toThrow(expect.objectContaining({ name: "HierarchyRequestError" }));
    expect(() => (list.insertBefore as (node: Node) => void)(stranger)).toThrow(expect.objectContaining({ name: "TypeError" }));
    expect(Object.keys(list)).not.toContain("removeChild");
    expect(overridesOn(byId("aside"))).toEqual([]);
    expect(Object.hasOwn(byId("aside"), "insertBefore")).toBe(false);
  });

  it("call the page's own override and put it back", async () => {
    const list = byId("list");
    const calls: string[] = [];
    const own = function (this: Node, child: Node): Node {
      calls.push((child as Element).id);
      return Node.prototype.removeChild.call(this, child);
    };
    Object.defineProperty(list, "removeChild", { value: own, configurable: true, writable: true, enumerable: true });
    createStructuralWrap([byId("b")], { id: "edit" });
    await render({ items: ["a", "b", "c"] });
    expect(calls).toEqual(["d"]);
    revertStructuralChange("edit");
    expect(Object.getOwnPropertyDescriptor(list, "removeChild")).toEqual({ value: own, configurable: true, writable: true, enumerable: true });
  });
});
