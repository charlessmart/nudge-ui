// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  clearActiveDraft,
  getActiveDraftChanges,
  reconcileDraftChanges,
  redo,
  resetDrafts,
  undo,
} from "../drafts/store.ts";
import { replaceActiveDraft } from "../changes/_testUtils.ts";
import {
  applyStructuralDeleteProjection,
  applyStructuralProjection,
  createStructuralDelete,
  createStructuralMove,
  getStructuralChangeDiagnostics,
  getStructuralDeletes,
  getStructuralChanges,
  getStructuralProjectionReports,
  recordCanvasStructuralProjectionReports,
  resetStructuralDeleteProjection,
  revertStructuralChange,
} from "./structuralProjection.ts";
import { isDeletePreview, textWithoutDeletes } from "./deletePreview.ts";

const shownText = () => textWithoutDeletes(document.body);

function add(text: string): HTMLElement {
  const el = document.createElement("button");
  el.dataset.cid = "RepeatedItem";
  el.dataset.src = "src/App.tsx:12:5";
  el.textContent = text;
  document.body.append(el);
  return el;
}

describe("structural delete projection", () => {
  beforeEach(() => {
    resetDrafts();
    resetStructuralDeleteProjection();
    document.body.replaceChildren();
  });

  it("stores only a durable rendered-instance target and deletes that item", () => {
    add("0.1");
    const target = add("0.2");
    add("0.3");
    const change = createStructuralDelete(target, "delete-1")!;

    expect(change).toEqual({
      id: "delete-1",
      kind: "delete",
      route: new URL("/", window.location.href).href,
      state: JSON.stringify({
        hash: "",
        history: null,
        rendered: [
          { tag: "button", cid: "RepeatedItem", src: "src/App.tsx:12:5", props: null, text: "0.1", ariaLabel: null },
          { tag: "button", cid: "RepeatedItem", src: "src/App.tsx:12:5", props: null, text: "0.3", ariaLabel: null },
        ],
      }),
      target: {
        sourceSite: { cid: "RepeatedItem", src: "src/App.tsx:12:5" },
        locator: { kind: "evidence", occurrence: 1, props: null, text: "0.2", ariaLabel: null },
      },
    });
    const report = applyStructuralDeleteProjection(document, getStructuralDeletes());
    expect(report).toEqual([{ changeId: "delete-1", status: "applied" }]);
    expect(shownText()).toBe("0.10.3");
  });

  it("leaves a changed target visible and reports missing", () => {
    add("0.1");
    const target = add("0.2");
    const change = createStructuralDelete(target, "delete-1")!;
    resetStructuralDeleteProjection();
    target.textContent = "updated";

    expect(applyStructuralDeleteProjection(document, [change]))
      .toEqual([{ changeId: "delete-1", status: "missing", reason: "target" }]);
    expect(target.isConnected).toBe(true);
    expect(getStructuralProjectionReports(document)).toEqual([{ changeId: "delete-1", status: "missing", reason: "target" }]);
  });

  it("leaves ambiguous repeated targets visible", () => {
    const first = add("");
    add("");
    const change = createStructuralDelete(first, "delete-1")!;

    expect(applyStructuralDeleteProjection(document, [change]))
      .toEqual([{ changeId: "delete-1", status: "ambiguous", reason: "target" }]);
    expect(document.querySelectorAll('[data-cid="RepeatedItem"]')).toHaveLength(2);
  });

  it("captures a sibling move with parent and before references, then reorders only that item", () => {
    const parent = document.createElement("section");
    parent.dataset.cid = "List";
    parent.dataset.src = "src/App.tsx:5:1";
    document.body.append(parent);
    const first = add("0.1");
    const second = add("0.2");
    const third = add("0.3");
    parent.append(first, second, third);

    const change = createStructuralMove(second, { parent, before: first }, "move-1");

    expect(change).toMatchObject({
      id: "move-1",
      kind: "move",
      target: { locator: { kind: "evidence", occurrence: 1, text: "0.2" } },
      destination: {
        parent: { sourceSite: { cid: "List", src: "src/App.tsx:5:1" } },
        before: { locator: { kind: "evidence", occurrence: 0, text: "0.1" } },
      },
      source: { parent: { sourceSite: { cid: "List", src: "src/App.tsx:5:1" } } },
      presentation: { sourceParentTag: "section", destinationParentTag: "section", fromIndex: 1, toIndex: 0 },
    });
    expect(applyStructuralProjection(document, getStructuralChanges()))
      .toEqual([{ changeId: "move-1", status: "applied" }]);
    expect(Array.from(parent.children).map((el) => el.textContent)).toEqual(["0.2", "0.1", "0.3"]);
  });

  it.each(["undo", "revert", "clear"])("restores a move without source coordinates on %s", (action) => {
    const parent = document.createElement("article");
    parent.dataset.cid = "astro:Article";
    document.body.append(parent);
    const first = add("First paragraph");
    const second = add("Second paragraph");
    first.removeAttribute("data-src");
    second.removeAttribute("data-src");
    parent.append(first, second);

    createStructuralMove(second, { parent, before: first }, "mdx-move");
    applyStructuralProjection(document, getStructuralChanges());
    expect(Array.from(parent.children)).toEqual([second, first]);
    expect(getStructuralProjectionReports(document)).toEqual([{ changeId: "mdx-move", status: "applied" }]);

    if (action === "undo") expect(undo()).toBe(true);
    else if (action === "revert") revertStructuralChange("mdx-move");
    else clearActiveDraft();

    expect(Array.from(parent.children)).toEqual([first, second]);
    expect(getStructuralChanges()).toEqual([]);
  });

  it("rejects a non-element anchor and leaves the source document unchanged", () => {
    const parent = document.createElement("section");
    parent.dataset.cid = "List";
    parent.dataset.src = "src/App.tsx:5:1";
    document.body.append(parent);
    const first = add("0.1");
    const second = add("0.2");
    parent.append(first, document.createTextNode("gap"), second);

    expect(createStructuralMove(second, { parent, before: first.nextSibling }, "move-1")).toBeNull();
    expect(getStructuralChanges()).toEqual([]);
    expect(Array.from(parent.children).map((el) => el.textContent)).toEqual(["0.1", "0.2"]);
  });

  it("reports a missing anchor without changing sibling order", () => {
    const parent = document.createElement("section");
    parent.dataset.cid = "List";
    parent.dataset.src = "src/App.tsx:5:1";
    document.body.append(parent);
    const first = add("0.1");
    const second = add("0.2");
    parent.append(first, second);
    const change = createStructuralMove(second, { parent, before: first }, "move-1")!;
    resetStructuralDeleteProjection();
    first.textContent = "changed";

    expect(applyStructuralProjection(document, [change]))
      .toEqual([{ changeId: "move-1", status: "missing", reason: "anchor" }]);
    expect(Array.from(parent.children).map((el) => el.textContent)).toEqual(["changed", "0.2"]);
  });

  it("reports a missing target without changing sibling order", () => {
    const parent = document.createElement("section");
    parent.dataset.cid = "List";
    parent.dataset.src = "src/App.tsx:5:1";
    document.body.append(parent);
    const first = add("0.1");
    const second = add("0.2");
    parent.append(first, second);
    const change = createStructuralMove(second, { parent, before: first }, "move-1")!;
    resetStructuralDeleteProjection();
    second.textContent = "changed";

    expect(applyStructuralProjection(document, [change]))
      .toEqual([{ changeId: "move-1", status: "missing", reason: "target" }]);
    expect(Array.from(parent.children).map((el) => el.textContent)).toEqual(["0.1", "changed"]);
  });

  it("retries a missing move when the matching rendered target mounts later", async () => {
    const parent = document.createElement("section");
    parent.dataset.cid = "List";
    parent.dataset.src = "src/App.tsx:5:1";
    document.body.append(parent);
    const target = add("0.2");
    const anchor = add("0.1");
    parent.append(anchor, target);

    const change = createStructuralMove(target, { parent, before: anchor }, "move-late-target")!;
    expect(change).not.toBeNull();
    resetStructuralDeleteProjection();
    const placeholder = document.createTextNode("0.2");
    target.replaceWith(placeholder);
    expect(applyStructuralProjection(document, [change])).toEqual([
      { changeId: "move-late-target", status: "missing", reason: "target" },
    ]);

    const remounted = document.createElement("button");
    remounted.dataset.cid = "RepeatedItem";
    remounted.dataset.src = "src/App.tsx:12:5";
    remounted.textContent = "0.2";
    placeholder.replaceWith(remounted);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(getStructuralProjectionReports(document)).toEqual([
      { changeId: "move-late-target", status: "applied" },
    ]);
    expect(parent.firstElementChild).toBe(remounted);
    expect(parent.lastElementChild).toBe(anchor);
  });

  it("does not continuously replay an applied change while another change remains unresolved", async () => {
    const appliedTarget = add("0.1");
    const missingTarget = add("0.2");
    const appliedChange = createStructuralDelete(appliedTarget, "delete-applied")!;
    const missingChange = createStructuralDelete(missingTarget, "delete-missing")!;
    resetStructuralDeleteProjection();
    missingTarget.textContent = "changed";

    expect(applyStructuralProjection(document, [appliedChange, missingChange])).toEqual([
      { changeId: "delete-applied", status: "applied" },
      { changeId: "delete-missing", status: "missing", reason: "target" },
    ]);

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(getStructuralProjectionReports(document)).toEqual([
      { changeId: "delete-applied", status: "applied" },
      { changeId: "delete-missing", status: "missing", reason: "target" },
    ]);
    expect(isDeletePreview(appliedTarget)).toBe(true);
    expect(isDeletePreview(missingTarget)).toBe(false);
  });

  it("does not redo a move when only the inspector's own nodes change", async () => {
    const parent = document.createElement("main");
    parent.dataset.cid = "List";
    parent.dataset.src = "src/List.tsx:3:1";
    document.body.append(parent);
    const first = add("First");
    first.dataset.src = "src/List.tsx:4:1";
    const second = add("Second");
    second.dataset.src = "src/List.tsx:5:1";
    parent.append(first, second);
    const move = createStructuralMove(second, { parent, before: first }, "move-1")!;
    // Two elements match this delete, so it stays open and asks for a replay on every change of the page.
    const same = add("");
    add("");
    const ambiguous = createStructuralDelete(same, "delete-ambiguous")!;
    expect(applyStructuralProjection(document, [move, ambiguous]).map(({ status }) => status)).toEqual(["applied", "ambiguous"]);
    const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
    await settled();
    await settled();

    let moves = 0;
    const observer = new MutationObserver((records) => {
      moves += records.filter(({ addedNodes }) => [...addedNodes].includes(second)).length;
    });
    observer.observe(parent, { childList: true });
    const probe = document.createElement("div");
    probe.setAttribute("data-nudge-ui", "attribution-probe");
    parent.append(probe);
    probe.remove();
    await settled();
    expect(moves).toBe(0);

    add("From the app");
    await settled();
    expect(moves).toBeGreaterThan(0);
    observer.disconnect();
  });

  it("captures a null anchor as append-to-end placement", () => {
    const parent = document.createElement("section");
    parent.dataset.cid = "List";
    parent.dataset.src = "src/App.tsx:5:1";
    document.body.append(parent);
    const first = add("0.1");
    const second = add("0.2");
    const third = add("0.3");
    parent.append(first, second, third);

    const change = createStructuralMove(first, { parent, before: null }, "move-append")!;

    expect(change.destination.before).toBeNull();
    expect(applyStructuralProjection(document, [change]))
      .toEqual([{ changeId: "move-append", status: "applied" }]);
    expect(Array.from(parent.children).map((el) => el.textContent)).toEqual(["0.2", "0.3", "0.1"]);
  });

  it("captures a cross-container move and rejects an invalid self-anchor", () => {
    const firstParent = document.createElement("section");
    firstParent.dataset.cid = "List";
    firstParent.dataset.src = "src/App.tsx:5:1";
    const secondParent = document.createElement("section");
    secondParent.dataset.cid = "OtherList";
    secondParent.dataset.src = "src/App.tsx:6:1";
    document.body.append(firstParent, secondParent);
    const first = add("0.1");
    const second = add("0.2");
    firstParent.append(first, second);

    const change = createStructuralMove(second, { parent: secondParent, before: null }, "move-cross");
    expect(change).toMatchObject({
      kind: "move",
      source: { parent: { sourceSite: { cid: "List", src: "src/App.tsx:5:1" } } },
      destination: { parent: { sourceSite: { cid: "OtherList", src: "src/App.tsx:6:1" } }, before: null },
      presentation: { sourceParentTag: "section", destinationParentTag: "section", fromIndex: 1, toIndex: 0 },
    });
    expect(createStructuralMove(second, { parent: firstParent, before: second }, "move-self")).toBeNull();
    expect(getStructuralChanges()).toEqual([change]);
    expect(applyStructuralProjection(document, getStructuralChanges()))
      .toEqual([{ changeId: "move-cross", status: "applied" }]);
    expect(Array.from(firstParent.children).map((el) => el.textContent)).toEqual(["0.1"]);
    expect(Array.from(secondParent.children).map((el) => el.textContent)).toEqual(["0.2"]);
  });

  it("replays a cross-container A-to-B-to-C sequence and restores it in reverse order", () => {
    const source = document.createElement("section");
    source.dataset.cid = "Source";
    source.dataset.src = "src/App.tsx:20:1";
    const middle = document.createElement("aside");
    middle.dataset.cid = "Middle";
    middle.dataset.src = "src/App.tsx:21:1";
    const destination = document.createElement("footer");
    destination.dataset.cid = "Destination";
    destination.dataset.src = "src/App.tsx:22:1";
    document.body.append(source, middle, destination);

    const target = document.createElement("button");
    target.dataset.cid = "MoveTarget";
    target.dataset.src = "src/App.tsx:23:1";
    target.textContent = "Target";
    source.append(target);

    createStructuralMove(target, { parent: middle, before: null }, "move-a-b");
    applyStructuralProjection(document, getStructuralChanges());
    expect(target.parentElement).toBe(middle);

    createStructuralMove(target, { parent: destination, before: null }, "move-b-c");
    expect(target.parentElement).toBe(destination);

    expect(undo()).toBe(true);
    expect(target.parentElement).toBe(middle);
    expect(redo()).toBe(true);
    expect(target.parentElement).toBe(destination);
    expect(getStructuralProjectionReports(document)).toEqual([
      { changeId: "move-a-b", status: "applied" },
      { changeId: "move-b-c", status: "applied" },
    ]);
  });

  it("fails closed when a target is no longer under its captured source parent", () => {
    const source = document.createElement("section");
    source.dataset.cid = "Source";
    source.dataset.src = "src/App.tsx:30:1";
    const destination = document.createElement("aside");
    destination.dataset.cid = "Destination";
    destination.dataset.src = "src/App.tsx:31:1";
    const target = document.createElement("button");
    target.dataset.cid = "MoveTarget";
    target.dataset.src = "src/App.tsx:32:1";
    source.append(target);
    document.body.append(source, destination);

    const change = createStructuralMove(target, { parent: destination, before: null }, "move-conflict")!;
    resetStructuralDeleteProjection();
    destination.append(target);

    expect(applyStructuralProjection(document, [change])).toEqual([
      { changeId: "move-conflict", status: "missing", reason: "source-parent" },
    ]);
    expect(target.parentElement).toBe(destination);
    expect(source.children).toHaveLength(0);
  });

  it("reports an ambiguous destination without moving the element", () => {
    const source = document.createElement("section");
    source.dataset.cid = "Source";
    source.dataset.src = "src/App.tsx:5:1";
    const destination = document.createElement("aside");
    destination.dataset.cid = "List";
    destination.dataset.src = "src/App.tsx:9:1";
    destination.textContent = "Empty";
    document.body.append(source, destination);
    const item = add("0.1");
    source.append(item);
    const change = createStructuralMove(item, { parent: destination, before: null }, "move-1")!;
    resetStructuralDeleteProjection();
    destination.after(destination.cloneNode(true));

    expect(applyStructuralProjection(document, [change]))
      .toEqual([{ changeId: "move-1", status: "ambiguous", reason: "destination-parent" }]);
    expect(item.parentElement).toBe(source);
  });

  it("reverts a projected delete by rebuilding this document from the canonical snapshot", () => {
    add("0.1");
    const target = add("0.2");
    add("0.3");
    createStructuralDelete(target, "delete-1");
    applyStructuralProjection(document, getStructuralChanges());
    expect(shownText()).not.toContain("0.2");

    expect(revertStructuralChange("delete-1")).toBe(true);
    expect(shownText()).toContain("0.2");
    expect(target.hasAttribute("style")).toBe(false);
    expect(getStructuralProjectionReports(document)).toEqual([]);
  });

  it("reconciles only verified structural changes and never restores them through history", () => {
    const first = add("0.1");
    const second = add("0.2");
    createStructuralDelete(first, "delete-verified");
    createStructuralDelete(second, "delete-review");
    applyStructuralProjection(document, getStructuralChanges());

    const draftId = getActiveDraftChanges().draftId;
    expect(reconcileDraftChanges(draftId, new Set(), new Set(["delete-verified"]))).toBe(1);
    expect(getStructuralChanges().map((change) => change.id)).toEqual(["delete-review"]);

    while (undo()) {
      expect(getStructuralChanges().some((change) => change.id === "delete-verified")).toBe(false);
    }
    while (redo()) {
      expect(getStructuralChanges().some((change) => change.id === "delete-verified")).toBe(false);
    }
  });

  it("undoes and redoes a projected same-parent move from its original relative placement", () => {
    const parent = document.createElement("section");
    parent.dataset.cid = "List";
    parent.dataset.src = "src/App.tsx:5:1";
    document.body.append(parent);
    const first = add("0.1");
    const second = add("0.2");
    const third = add("0.3");
    parent.append(first, second, third);
    createStructuralMove(third, { parent, before: first }, "move-1");
    applyStructuralProjection(document, getStructuralChanges());
    expect(Array.from(parent.children).map((el) => el.textContent)).toEqual(["0.3", "0.1", "0.2"]);

    expect(undo()).toBe(true);
    expect(Array.from(parent.children).map((el) => el.textContent)).toEqual(["0.1", "0.2", "0.3"]);
    expect(redo()).toBe(true);
    expect(Array.from(parent.children).map((el) => el.textContent)).toEqual(["0.3", "0.1", "0.2"]);
  });

  it("clears canonical changes and restores a projected delete", () => {
    add("0.1");
    const target = add("0.2");
    createStructuralDelete(target, "delete-1");
    applyStructuralProjection(document, getStructuralChanges());
    expect(isDeletePreview(target)).toBe(true);

    clearActiveDraft();
    expect(getStructuralChanges()).toEqual([]);
    expect(shownText()).toContain("0.2");
    expect(undo()).toBe(false);
    expect(redo()).toBe(false);
  });

  it("clears host and Canvas diagnostics with the canonical snapshot", () => {
    const target = add("0.2");
    createStructuralDelete(target, "delete-1");
    applyStructuralProjection(document, getStructuralChanges());
    recordCanvasStructuralProjectionReports("card-1", 1, [{ changeId: "delete-1", status: "applied" }]);
    expect(getStructuralChangeDiagnostics("delete-1")).toHaveLength(2);

    clearActiveDraft();

    expect(getStructuralChangeDiagnostics("delete-1")).toEqual([]);
    expect(isDeletePreview(target)).toBe(false);
  });

  it("hydrates a valid canonical snapshot without creating history and projects it locally", () => {
    add("0.1");
    const target = add("0.2");
    const captured = createStructuralDelete(target, "delete-1")!;
    clearActiveDraft();

    replaceActiveDraft([], [captured]);

    expect(getStructuralChanges()).toEqual([captured]);
    expect(shownText()).toBe("0.1");
    expect(undo()).toBe(false);
    expect(redo()).toBe(false);
  });

  it("accepts only current canvas reports and keeps the newest revision", () => {
    const target = add("0.2");
    createStructuralDelete(target, "delete-1");

    recordCanvasStructuralProjectionReports("card-1", 2, [{ changeId: "delete-1", status: "applied" }]);
    expect(getStructuralChangeDiagnostics("delete-1")).toContainEqual({
      document: "Canvas card-1", changeId: "delete-1", status: "applied",
    });

    recordCanvasStructuralProjectionReports("card-1", 1, [{ changeId: "delete-1", status: "overridden", reason: "react-override" }]);
    expect(getStructuralChangeDiagnostics("delete-1")).toContainEqual({
      document: "Canvas card-1", changeId: "delete-1", status: "applied",
    });

    recordCanvasStructuralProjectionReports("card-1", 3, [{ changeId: "other", status: "missing", reason: "target" }]);
    expect(getStructuralChangeDiagnostics("delete-1")).toContainEqual({
      document: "Canvas card-1", changeId: "delete-1", status: "applied",
    });

    recordCanvasStructuralProjectionReports("card-1", 3, [{ changeId: "delete-1", status: "overridden", reason: "react-override" }]);
    expect(getStructuralChangeDiagnostics("delete-1")).toContainEqual({
      document: "Canvas card-1", changeId: "delete-1", status: "overridden", reason: "react-override",
    });
  });

  it("hides the element React renders in place of a deleted one", async () => {
    add("0.1");
    const target = add("0.2");
    const change = createStructuralDelete(target, "delete-1")!;
    applyStructuralProjection(document, [change]);
    const remounted = document.createElement("button");
    remounted.dataset.cid = "RepeatedItem";
    remounted.dataset.src = "src/App.tsx:12:5";
    remounted.textContent = "0.2";
    target.replaceWith(remounted);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(isDeletePreview(remounted)).toBe(true);
    expect(shownText()).toBe("0.1");
    expect(getStructuralProjectionReports(document)).toEqual([{ changeId: "delete-1", status: "applied" }]);
  });

  it.each([
    ["text", (element: HTMLElement) => { element.firstChild!.nodeValue = "updated"; }],
    ["tracked props", (element: HTMLElement) => { element.dataset.cprops = '{"id":"updated"}'; }],
  ])("keeps a move, and can still take it back, when React changes the element's %s in place", async (_, update) => {
    const parent = document.createElement("section");
    parent.dataset.cid = "List";
    parent.dataset.src = "src/App.tsx:5:1";
    document.body.append(parent);
    const first = add("0.1");
    const second = add("0.2");
    parent.append(first, second);
    createStructuralMove(second, { parent, before: first }, "move-1");

    update(second);
    await Promise.resolve();
    await Promise.resolve();
    expect(getStructuralProjectionReports(document)).toEqual([{ changeId: "move-1", status: "applied" }]);
    expect(Array.from(parent.children)).toEqual([second, first]);

    applyStructuralProjection(document, []);
    expect(Array.from(parent.children)).toEqual([first, second]);
  });
});
