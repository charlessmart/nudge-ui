// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { getActiveDraftChanges, redo, resetDrafts, undo } from "../drafts/store.ts";
import {
  applyStructuralProjection,
  createStructuralDelete,
  createStructuralMove,
  createStructuralUnwrap,
  createStructuralWrap,
  getStructuralChanges,
  getStructuralProjectionReports,
  getStructuralWrapLegality,
  resetStructuralDeleteProjection,
  revertStructuralChange,
} from "./structuralProjection.ts";
import { findWrapperElement, WRAPPER_CID, wrapperSelector, wrapperSource } from "../changes/wrapperIdentity.ts";
import { isStructuralChange } from "./structuralProjectionBoundary.ts";
import { unwrapRejection, wrapElements, wrapperLayoutStyles } from "../overlay/structuralGestures.ts";
import { isDeletePreview } from "./deletePreview.ts";
import { setStyle } from "../tokens/editActions.ts";
import type { ElementChangeRecord } from "../changes/types.ts";
import { configureNudgeUiRuntime, getNudgeUiRuntimeConfig } from "../runtime/runtimeConfig.ts";

function tracked<K extends keyof HTMLElementTagNameMap>(tag: K, src: string, text = ""): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.dataset.cid = "Pricing";
  element.dataset.src = src;
  element.textContent = text;
  return element;
}

function pricing() {
  const section = tracked("section", "src/pages/Pricing.tsx:40:5");
  const heading = tracked("h2", "src/pages/Pricing.tsx:41:7", "Plans");
  const first = tracked("article", "src/pages/Pricing.tsx:42:7", "Starter");
  const second = tracked("article", "src/pages/Pricing.tsx:45:7", "Pro");
  const note = tracked("p", "src/pages/Pricing.tsx:48:7", "Billed yearly");
  section.append(heading, first, second, note);
  document.body.append(section);
  return { section, heading, first, second, note };
}

function wrapperIn(parent: HTMLElement): HTMLElement | null {
  return parent.querySelector<HTMLElement>(`[data-cid="${WRAPPER_CID}"]`);
}

describe("structural wraps", () => {
  beforeEach(() => {
    resetDrafts();
    resetStructuralDeleteProjection();
    document.body.replaceChildren();
  });

  it("records where each wrapped element is written and previews one wrapper around them", () => {
    const { section, heading, first, second, note } = pricing();

    const change = createStructuralWrap([second, first], { id: "wrap-1" });

    expect(change).toEqual({
      id: "wrap-1",
      kind: "wrap",
      targets: [
        {
          target: { sourceSite: { cid: "Pricing", src: "src/pages/Pricing.tsx:42:7" }, locator: { kind: "evidence", occurrence: 0, props: null, text: "Starter", ariaLabel: null, unique: true } },
          name: "article",
          site: "src/pages/Pricing.tsx:42:7",
        },
        {
          target: { sourceSite: { cid: "Pricing", src: "src/pages/Pricing.tsx:45:7" }, locator: { kind: "evidence", occurrence: 0, props: null, text: "Pro", ariaLabel: null, unique: true } },
          name: "article",
          site: "src/pages/Pricing.tsx:45:7",
        },
      ],
      parent: { sourceSite: { cid: "Pricing", src: "src/pages/Pricing.tsx:40:5" }, locator: { kind: "evidence", occurrence: 0, props: null, text: "PlansStarterProBilled yearly", ariaLabel: null, unique: true } },
      parentTag: "section",
    });
    expect(isStructuralChange(change)).toBe(true);
    const wrapper = wrapperIn(section)!;
    expect(wrapper.getAttribute("data-src")).toBe(wrapperSource("wrap-1"));
    expect(Array.from(section.children)).toEqual([heading, wrapper, note]);
    expect(Array.from(wrapper.children)).toEqual([first, second]);
    expect(getStructuralProjectionReports(document)).toEqual([{ changeId: "wrap-1", status: "applied" }]);
  });

  it("commits starting styles with the wrap, so one undo removes both and redo brings both back", () => {
    const { section, first, second } = pricing();

    createStructuralWrap([first, second], {
      id: "wrap-1",
      styles: [{ property: "display", value: "flex", oldRawValue: "block" }],
    });
    expect(getActiveDraftChanges().changes).toEqual([expect.objectContaining({
      cid: WRAPPER_CID, selector: wrapperSelector("wrap-1"), property: "display", rawValue: "flex", oldRawValue: "block",
    })]);

    expect(undo()).toBe(true);
    expect(getActiveDraftChanges().changes).toEqual([]);
    expect(getStructuralChanges()).toEqual([]);
    expect(wrapperIn(section)).toBeNull();

    expect(redo()).toBe(true);
    expect(getActiveDraftChanges().changes).toHaveLength(1);
    expect(wrapperIn(section)?.children).toHaveLength(2);
  });

  it("keeps a panel edit on the wrapper keyed with its starting style", () => {
    const { section, first, second } = pricing();
    createStructuralWrap([first, second], {
      id: "wrap-1",
      styles: [{ property: "row-gap", value: "8px", oldRawValue: "normal" }],
    });

    setStyle(wrapperIn(section)!, "row-gap", "24px");

    const [record] = getActiveDraftChanges().changes as ElementChangeRecord[];
    expect(getActiveDraftChanges().changes).toHaveLength(1);
    expect(record).toMatchObject({ property: "row-gap", rawValue: "24px", oldRawValue: "normal" });
  });

  it("restores the original order, including text between the wrapped elements, on revert", () => {
    const { section, heading, first, second, note } = pricing();
    const space = document.createTextNode(" ");
    section.insertBefore(space, second);
    const before = Array.from(section.childNodes);

    createStructuralWrap([first, second], { id: "wrap-1" });
    expect(Array.from(section.childNodes)).toEqual([heading, wrapperIn(section), space, note]);
    expect(revertStructuralChange("wrap-1")).toBe(true);

    expect(Array.from(section.childNodes)).toEqual(before);
    expect(getStructuralChanges()).toEqual([]);
  });

  it("refuses elements that are not adjacent siblings, have text between them, or sit where a div can't go", () => {
    const { section, heading, first, second, note } = pricing();
    const elsewhere = tracked("div", "src/pages/Pricing.tsx:60:3");
    document.body.append(elsewhere);

    expect(getStructuralWrapLegality([first, elsewhere])).toMatchObject({ valid: false, problem: "not-siblings" });
    expect(getStructuralWrapLegality([heading, second])).toMatchObject({ valid: false, problem: "not-adjacent" });
    section.insertBefore(document.createTextNode("or"), second);
    expect(getStructuralWrapLegality([first, second])).toMatchObject({ valid: false, problem: "text-between" });

    const paragraph = tracked("p", "src/pages/Pricing.tsx:70:3");
    const bold = tracked("strong", "src/pages/Pricing.tsx:70:6", "Save");
    paragraph.append(bold);
    document.body.append(paragraph);
    expect(getStructuralWrapLegality([bold])).toMatchObject({ valid: false, problem: "illegal-parent" });

    expect(getStructuralWrapLegality([note])).toMatchObject({ valid: true, parent: section, elements: [note] });
  });

  it("explains a refused wrap in words, and refuses part of a list rendered from one line", () => {
    const list = tracked("ul", "src/Plans.tsx:3:5");
    const items = ["One", "Two", "Three"].map((text) => tracked("li", "src/Plans.tsx:4:9", text));
    list.append(...items);
    document.body.append(list);

    expect(wrapElements([items[0]!, items[1]!])).toEqual({
      change: null,
      rejection: { message: "Select every item of this list to wrap them together" },
    });
    expect(wrapElements(items).change).not.toBeNull();

    const { heading, second } = pricing();
    expect(wrapElements([heading, second]).rejection?.message).toBe("Select elements that sit next to each other to wrap them");
    const untracked = document.createElement("div");
    document.body.append(untracked);
    expect(wrapElements([untracked]).rejection?.message).toBe("Can't wrap this element: it isn't traced to your source");
  });

  it("carries a flex parent's flow into the wrapper so the wrapped elements keep their layout", () => {
    const { section, first, second } = pricing();
    section.style.display = "flex";
    section.style.flexDirection = "column";
    section.style.alignItems = "center";

    expect(wrapperLayoutStyles(section, [first, second])).toEqual(expect.arrayContaining([
      { property: "display", value: "flex", oldRawValue: "block" },
      { property: "flex-direction", value: "column", oldRawValue: "row" },
      { property: "align-items", value: "center", oldRawValue: "normal" },
    ]));
    section.style.display = "grid";
    expect(wrapperLayoutStyles(section, [first, second])).toContainEqual({ property: "display", value: "flex", oldRawValue: "block" });
  });

  it("addresses the wrapper by its id, so moves into it survive its copy changing", () => {
    const { section, heading, first, second } = pricing();
    createStructuralWrap([first, second], { id: "wrap-1" });
    const wrapper = findWrapperElement(document, "wrap-1")!;

    const move = createStructuralMove(heading, { parent: wrapper, before: null }, "move-1");
    expect(move?.destination.parent).toEqual({
      sourceSite: { cid: WRAPPER_CID, src: wrapperSource("wrap-1") },
      locator: { kind: "evidence", occurrence: 0, props: null, text: null, ariaLabel: null },
    });
    expect(findWrapperElement(document, "wrap-1")).toBe(wrapper);
    expect(Array.from(wrapper.children)).toEqual([first, second, heading]);

    resetStructuralDeleteProjection();
    expect(applyStructuralProjection(document, getStructuralChanges())).toEqual([
      { changeId: "wrap-1", status: "applied" },
      { changeId: "move-1", status: "applied" },
    ]);
    expect(Array.from(findWrapperElement(document, "wrap-1")!.children)).toEqual([first, second, heading]);
    expect(section.firstElementChild).toBe(findWrapperElement(document, "wrap-1"));
  });

  it("reverting a wrap also drops its wrapper's styles and the moves into it", () => {
    const { section, heading, first, second, note } = pricing();
    createStructuralWrap([first, second], {
      id: "wrap-1",
      styles: [{ property: "display", value: "flex", oldRawValue: "block" }],
    });
    createStructuralMove(heading, { parent: findWrapperElement(document, "wrap-1")!, before: null }, "move-1");

    expect(revertStructuralChange("wrap-1")).toBe(true);

    expect(getStructuralChanges()).toEqual([]);
    expect(getActiveDraftChanges().changes).toEqual([]);
    expect(Array.from(section.children)).toEqual([heading, first, second, note]);
  });

  it("ignores a drag's drop slot inside the wrapper, so dragging into it keeps the wrap", async () => {
    const { first, second } = pricing();
    createStructuralWrap([first, second], { id: "wrap-1" });
    const slot = document.createElement("div");
    slot.setAttribute("data-nudge-ui", "drop-placeholder");

    findWrapperElement(document, "wrap-1")!.append(slot);
    await Promise.resolve();

    expect(getStructuralProjectionReports(document)).toEqual([{ changeId: "wrap-1", status: "applied" }]);
  });

  it("removes its own wrapper on revert even after the page changed what is inside it", async () => {
    const { section, heading, first, second, note } = pricing();
    createStructuralWrap([first, second], { id: "wrap-1" });
    second.remove();
    await Promise.resolve();

    expect(revertStructuralChange("wrap-1")).toBe(true);

    expect(wrapperIn(section)).toBeNull();
    expect(Array.from(section.children)).toEqual([heading, first, note]);
  });

  it("reports an override when the page replaces a wrapped element", async () => {
    const { first, second } = pricing();
    createStructuralWrap([first, second], { id: "wrap-1" });

    second.remove();
    await Promise.resolve();

    expect(getStructuralProjectionReports(document)).toEqual([
      { changeId: "wrap-1", status: "overridden", reason: "react-override" },
    ]);
  });

  it("reports an override when the page restyles an unwrapped element", async () => {
    const { section, heading, first, second, note } = pricing();
    const group = tracked("div", "src/pages/Pricing.tsx:41:5");
    group.append(heading, first);
    section.replaceChildren(group, second, note);
    createStructuralUnwrap(group, "unwrap-1");

    group.style.setProperty("display", "block", "important");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(getStructuralProjectionReports(document)).toEqual([
      { changeId: "unwrap-1", status: "overridden", reason: "react-override" },
    ]);
  });

  it("unwraps an element: its contents take its place, a wrap can regroup them, and revert puts it back", () => {
    const { section, heading, first, second, note } = pricing();
    const group = tracked("div", "src/pages/Pricing.tsx:41:5");
    group.append(heading, first);
    section.replaceChildren(group, second, note);
    expect(unwrapRejection(group)).toBeNull();
    expect(unwrapRejection(section)).toMatch(/parent isn't traced/);

    const unwrap = createStructuralUnwrap(group, "unwrap-1");
    expect(unwrap).toMatchObject({ kind: "unwrap", targetTag: "div", parentTag: "section", children: [{ name: "h2" }, { name: "article" }] });
    expect(isStructuralChange(unwrap)).toBe(true);
    expect(Array.from(section.children).filter((child) => !isDeletePreview(child))).toEqual([heading, first, second, note]);
    expect(isDeletePreview(group)).toBe(true);

    createStructuralWrap([second, note], { id: "wrap-1" });
    expect(getStructuralProjectionReports(document)).toEqual([
      { changeId: "unwrap-1", status: "applied" },
      { changeId: "wrap-1", status: "applied" },
    ]);
    expect(Array.from(findWrapperElement(document, "wrap-1")!.children)).toEqual([second, note]);

    expect(revertStructuralChange("wrap-1")).toBe(true);
    expect(revertStructuralChange("unwrap-1")).toBe(true);
    expect(Array.from(section.children)).toEqual([group, second, note]);
    expect(Array.from(group.children)).toEqual([heading, first]);
    expect(isDeletePreview(group)).toBe(false);
  });

  it("drops the unwrapped element's own style edits with the unwrap, and undo restores both", () => {
    const { section, heading, first, second, note } = pricing();
    const group = tracked("div", "src/pages/Pricing.tsx:41:5");
    group.append(heading, first);
    section.replaceChildren(group, second, note);
    setStyle(group, "padding", "24px");
    expect(getActiveDraftChanges().changes).toHaveLength(1);

    expect(createStructuralUnwrap(group, "unwrap-1")).not.toBeNull();
    expect(getActiveDraftChanges().changes).toEqual([]);
    expect(getStructuralChanges().map((change) => change.id)).toEqual(["unwrap-1"]);

    expect(undo()).toBe(true);
    expect(getActiveDraftChanges().changes).toHaveLength(1);
    expect(getActiveDraftChanges().changes[0]).toMatchObject({ property: "padding", rawValue: "24px" });
    expect(getStructuralChanges()).toEqual([]);
    expect(isDeletePreview(group)).toBe(false);
  });
});

describe("structural edits after the framework rebuilds the page", () => {
  beforeEach(() => {
    resetDrafts();
    resetStructuralDeleteProjection();
    document.body.replaceChildren();
  });

  const settle = () => new Promise((resolve) => setTimeout(resolve));
  const shown = (section: HTMLElement) => Array.from(section.children).filter((child) => !isDeletePreview(child)).map((child) => child.textContent);

  async function rebuild(section: HTMLElement) {
    section.remove();
    await settle();
    expect(getStructuralProjectionReports(document)).toMatchObject([{ status: "missing" }]);
    const next = pricing();
    await settle();
    expect(getStructuralProjectionReports(document)).toMatchObject([{ status: "applied" }]);
    return next;
  }

  it("wraps the replacements", async () => {
    const { section, first, second } = pricing();
    createStructuralWrap([first, second], { id: "wrap-1" });
    applyStructuralProjection(document, getStructuralChanges());
    const next = await rebuild(section);
    expect(Array.from(wrapperIn(next.section)!.children)).toEqual([next.first, next.second]);
  });

  it("wraps again when only one wrapped element is replaced", async () => {
    const { section, first, second } = pricing();
    createStructuralWrap([first, second], { id: "wrap-1" });
    applyStructuralProjection(document, getStructuralChanges());
    const replacement = first.cloneNode(true) as HTMLElement;
    first.replaceWith(replacement);
    await settle();
    expect(getStructuralProjectionReports(document)).toMatchObject([{ status: "applied" }]);
    expect(Array.from(wrapperIn(section)!.children)).toEqual([replacement, second]);
  });

  it("keeps the wrapper around the rest when the app drops one wrapped element", async () => {
    const { section, first, second } = pricing();
    createStructuralWrap([first, second], { id: "wrap-1" });
    applyStructuralProjection(document, getStructuralChanges());
    first.remove();
    await settle();
    expect(Array.from(wrapperIn(section)!.children)).toEqual([second]);
  });

  it("deletes the replacement", async () => {
    const { section, first } = pricing();
    createStructuralDelete(first, "delete-1");
    applyStructuralProjection(document, getStructuralChanges());
    expect(shown((await rebuild(section)).section)).toEqual(["Plans", "Pro", "Billed yearly"]);
  });

  it("moves the replacement", async () => {
    const { section, first, note } = pricing();
    createStructuralMove(note, { parent: section, before: first }, "move-1");
    applyStructuralProjection(document, getStructuralChanges());
    expect(shown((await rebuild(section)).section)).toEqual(["Plans", "Billed yearly", "Starter", "Pro"]);
  });

  it("unwraps the replacement", async () => {
    const build = () => {
      const section = tracked("section", "src/pages/Pricing.tsx:40:5");
      const group = tracked("div", "src/pages/Pricing.tsx:41:7");
      group.append(tracked("p", "src/pages/Pricing.tsx:42:9", "One"), tracked("p", "src/pages/Pricing.tsx:43:9", "Two"));
      section.append(group);
      document.body.append(section);
      return { section, group };
    };
    const { section, group } = build();
    createStructuralUnwrap(group, "unwrap-1");
    applyStructuralProjection(document, getStructuralChanges());
    section.remove();
    await settle();
    const next = build();
    await settle();
    expect(getStructuralProjectionReports(document)).toMatchObject([{ status: "applied" }]);
    expect(shown(next.section)).toEqual(["One", "Two"]);
  });

  it("leaves applied edits alone on each mutation while another edit belongs to a different page", async () => {
    const { first, second, note, section } = pricing();
    createStructuralWrap([first, second], { id: "wrap-1" });
    const elsewhere = tracked("p", "src/pages/About.tsx:3:3", "About");
    section.after(elsewhere);
    createStructuralDelete(elsewhere, "delete-1");
    elsewhere.remove();
    applyStructuralProjection(document, getStructuralChanges());
    await settle();

    let moved = 0;
    const observer = new MutationObserver((records) => { moved += records.filter((record) => record.target === section).length; });
    observer.observe(document.body, { childList: true, subtree: true });
    note.append("!");
    await settle();
    observer.disconnect();
    expect(moved).toBe(0);
    expect(wrapperIn(section)).not.toBeNull();
  });

  describe("when an element moves to another line", () => {
    const shiftTo = (line: number, element: HTMLElement, text = element.textContent) => {
      element.dataset.src = `src/pages/Pricing.tsx:${line}:7`;
      element.textContent = text;
    };

    it("lets go of an element that now shows other code, and takes it back with its own", async () => {
      const { section, heading, note } = pricing();
      createStructuralWrap([heading], { id: "wrap-1" });
      createStructuralDelete(note, "delete-1");

      shiftTo(60, heading, "No plans yet");
      shiftTo(61, note, "Ask us");
      await settle();
      expect(wrapperIn(section)).toBeNull();
      expect(shown(section)).toEqual(["No plans yet", "Starter", "Pro", "Ask us"]);

      shiftTo(41, heading, "Plans");
      shiftTo(48, note, "Billed yearly");
      await settle();
      expect(wrapperIn(section)!.textContent).toBe("Plans");
      expect(shown(section)).toEqual(["Plans", "Starter", "Pro"]);
    });

    it("keeps the edits when the host does not report moved code", async () => {
      const config = getNudgeUiRuntimeConfig();
      configureNudgeUiRuntime({ ...config, host: "nextjs-react" });
      try {
        const { section, heading, first, second, note } = pricing();
        createStructuralWrap([heading], { id: "wrap-1" });
        createStructuralDelete(note, "delete-1");

        [heading, first, second, note].forEach((element, index) => shiftTo(50 + index, element));
        await settle();
        createStructuralDelete(first, "delete-2");
        expect(wrapperIn(section)!.textContent).toBe("Plans");
        expect(shown(section)).toEqual(["Plans", "Pro"]);
      } finally {
        configureNudgeUiRuntime(config);
      }
    });
  });

  describe("when text on the page changed since the edit", () => {
    const list = (...names: string[]) => {
      const parent = tracked("ul", "src/Threads.tsx:3:5");
      const items = names.map((name) => tracked("li", "src/Threads.tsx:4:7", name));
      parent.append(...items);
      document.body.append(parent);
      applyStructuralProjection(document, getStructuralChanges());
      return { parent, items };
    };

    it("applies to what the same line draws on another page, if it drew one element", async () => {
      const { section, heading, note } = pricing();
      createStructuralWrap([heading], { id: "wrap-1" });
      createStructuralDelete(note, "delete-1");
      applyStructuralProjection(document, getStructuralChanges());

      section.remove();
      const next = pricing();
      next.heading.textContent = "Team plans";
      next.note.textContent = "Billed monthly";
      await settle();

      expect(wrapperIn(next.section)!.textContent).toBe("Team plans");
      expect(shown(next.section)).toEqual(["Team plans", "Starter", "Pro"]);
    });

    it("leaves another page alone if the line drew several", async () => {
      const { parent, items } = list("One", "Two");
      createStructuralDelete(items[1]!, "delete-1");
      parent.remove();
      const next = list("Three");
      await settle();
      expect(shown(next.parent)).toEqual(["Three"]);
    });

    it("keeps a delete, a move and an unwrap in place while another edit is made", () => {
      const { parent, items: [one, two, three, four] } = list("One", "Two", "Three", "Four");
      two!.replaceChildren(tracked("b", "src/Threads.tsx:5:9", "Two"));
      createStructuralDelete(one!, "delete-1");
      createStructuralMove(four!, { parent, before: three! }, "move-1");
      createStructuralUnwrap(two!, "unwrap-1");
      const before = shown(parent);
      expect(before).toEqual(["Two", "Four", "Three"]);

      one!.append(", 1 min ago");
      four!.append(", 1 min ago");
      three!.append(", 1 min ago");
      const other = list("Elsewhere").items[0]!;
      createStructuralDelete(other, "delete-2");

      expect(shown(parent)).toEqual(["Two", "Four, 1 min ago", "Three, 1 min ago"]);
    });

    it("keeps a wrap in one of several cards when text elsewhere in that card changes", () => {
      const { items } = list("", "");
      const [card, other] = items.map((item, index) => {
        const title = tracked("h3", "src/Threads.tsx:5:9", `Card ${index}`);
        const age = tracked("small", "src/Threads.tsx:6:9", "now");
        item.append(title, age);
        return { item, title, age };
      });
      createStructuralWrap([card!.title], { id: "wrap-1" });
      card!.age.textContent = "1 min ago";
      createStructuralDelete(other!.title, "delete-1");
      expect(wrapperIn(card!.item)!.textContent).toBe("Card 0");
    });
  });
});
