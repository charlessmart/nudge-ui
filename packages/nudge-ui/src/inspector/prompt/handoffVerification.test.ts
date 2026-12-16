// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendChange, clearActiveDraft, getChangesList, resetDrafts } from "../drafts/store.ts";
import type { ChangeRecord, ElementChangeRecord } from "../changes/types.ts";
import type { StructuralChange, StructuralWrap } from "../changes/structuralTypes.ts";
import { WRAPPER_CID, wrapperSource, wrapperStyleRecord } from "../changes/wrapperIdentity.ts";
import { setNudgeUiHostDevFlag } from "../runtime/devFlag.ts";
import { attachLoopbackFrame } from "../__stubs__/loopbackRenderer.ts";
import { configureNudgeUiRuntime, getNudgeUiRuntimeConfig } from "../runtime/runtimeConfig.ts";
import {
  applyStructuralProjection,
  createStructuralDelete,
  createStructuralUnwrap,
  getStructuralChanges,
  resetStructuralDeleteProjection,
} from "../projection/structuralProjection.ts";
import { isDeletePreview } from "../projection/deletePreview.ts";
import {
  captureHandoffOwner,
  verifiedChangeKeys,
  verifiedWraps,
  verifyAndReconcileHandoff,
  type HandoffSnapshot,
} from "./handoffVerification.ts";

function snapshot(
  changes: readonly ChangeRecord[],
  structuralChanges: readonly StructuralChange[] = [],
): HandoffSnapshot {
  return { owner: captureHandoffOwner(), changes, structuralChanges };
}

function styleChange(property: string, rawValue: string): ElementChangeRecord {
  return {
    cid: "Card",
    file: "src/Card.tsx",
    line: 4,
    selector: '[data-cid="Card"]',
    property,
    oldToken: null,
    newToken: null,
    oldRawValue: property === "color" ? "black" : "0px",
    rawValue,
    source: { file: "src/Card.tsx", line: 4, component: "Card" },
  };
}

function movedCard(src: string): HTMLElement {
  const card = document.createElement("div");
  card.dataset.cid = "Card";
  card.dataset.src = src;
  card.dataset.cprops = 'className="card"';
  return card;
}

function movedStyleChange(): ElementChangeRecord {
  return {
    ...styleChange("color", "rgb(255, 0, 0)"),
    column: 3,
    selector: '[data-cid="Card"][data-src="src/Card.tsx:4:3"]',
    sourceEvidence: { tagName: "div", props: 'className="card"' },
  };
}

function addItem(text: string): HTMLElement {
  const el = document.createElement("button");
  el.dataset.cid = "RepeatedItem";
  el.dataset.src = "src/App.tsx:12:5";
  el.textContent = text;
  document.body.append(el);
  return el;
}

let detachFrame: () => void = () => undefined;

describe("handoff verification", () => {
  beforeEach(() => {
    setNudgeUiHostDevFlag(true);
    configureNudgeUiRuntime({ ...getNudgeUiRuntimeConfig(), demo: true });
    resetDrafts();
    resetStructuralDeleteProjection();
    document.head.replaceChildren();
    const card = document.createElement("div");
    card.dataset.cid = "Card";
    document.body.replaceChildren(card);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    detachFrame = attachLoopbackFrame();
  });

  afterEach(() => {
    detachFrame();
    document.documentElement.removeAttribute("data-nudge-ui-editor");
    clearActiveDraft();
    resetStructuralDeleteProjection();
    window.history.replaceState({}, "", "/");
    vi.unstubAllGlobals();
  });

  it("removes only the sent record that the refreshed source now renders", async () => {
    const sent = styleChange("color", "rgb(255, 0, 0)");
    const unresolved = styleChange("margin-left", "12px");
    appendChange(sent);
    appendChange(unresolved);
    const handoff = snapshot(getChangesList());

    const authored = document.createElement("style");
    authored.textContent = '[data-cid="Card"] { color: rgb(255, 0, 0); }';
    document.head.prepend(authored);

    await expect(verifyAndReconcileHandoff(handoff)).resolves.toBe(1);
    expect(getChangesList()).toMatchObject([{ property: "margin-left", rawValue: "12px" }]);
  });

  describe("token edits that paint what the page already painted", () => {
    const SPACE_4 = { name: "--space-4", value: "16px", source: "tokens.css:4" };
    const SPACE_ALT = { name: "--space-alt", value: "16px", source: "tokens.css:5" };

    function tokenEdit(oldToken: typeof SPACE_4, newToken: typeof SPACE_4 | null): ElementChangeRecord {
      // A detach records what the element painted; a swap records no value.
      const { oldRawValue: _unrecorded, ...swap } = { ...styleChange("padding-top", `var(${newToken?.name})`), oldToken, newToken };
      return newToken ? swap : { ...styleChange("padding-top", "16px"), oldToken, newToken, oldRawValue: "16px" };
    }

    async function verifyAgainst(authored: string, change: ElementChangeRecord): Promise<number> {
      // Every value paints 16px, so the painted value alone cannot tell the edit from the original.
      vi.spyOn(window, "getComputedStyle").mockImplementation(() => ({
        getPropertyValue: (property: string) => property === "padding-top" ? "16px" : "",
      }) as CSSStyleDeclaration);
      appendChange(change);
      const handoff = snapshot(getChangesList());
      const style = document.createElement("style");
      style.textContent = `:root { --space-4: 16px; --space-alt: 16px; } [data-cid="Card"] { padding-top: ${authored}; }`;
      document.head.prepend(style);
      try {
        return await verifyAndReconcileHandoff(handoff);
      } finally {
        vi.mocked(window.getComputedStyle).mockRestore();
      }
    }

    it("keeps a detach while the source still uses the token", async () => {
      await expect(verifyAgainst("var(--space-4)", tokenEdit(SPACE_4, null))).resolves.toBe(0);
      expect(getChangesList()).toHaveLength(1);
    });

    it("resolves a detach the source wrote as a raw value", async () => {
      await expect(verifyAgainst("16px", tokenEdit(SPACE_4, null))).resolves.toBe(1);
    });

    it("resolves a detach the source wrote with a different token", async () => {
      await expect(verifyAgainst("var(--space-alt)", tokenEdit(SPACE_4, null))).resolves.toBe(1);
    });

    it("keeps a detach while the source still uses a token the element itself overrides", async () => {
      // `.card { --space-4: 20px }`: the element paints 20px from the token, where the document's own token is 16px.
      vi.spyOn(window, "getComputedStyle").mockImplementation((element) => ({
        getPropertyValue: (property: string) => {
          if (property !== "padding-top") return "";
          const inline = (element as HTMLElement).style.getPropertyValue("padding-top");
          if (inline && !inline.startsWith("var(")) return inline;
          return element.closest('[data-cid="Card"]') ? "20px" : "16px";
        },
      }) as CSSStyleDeclaration);
      appendChange({ ...styleChange("padding-top", "20px"), oldToken: SPACE_4, oldRawValue: "20px" });
      const handoff = snapshot(getChangesList());
      const style = document.createElement("style");
      style.textContent = '[data-cid="Card"] { --space-4: 20px; padding-top: var(--space-4); }';
      document.head.prepend(style);
      try {
        await expect(verifyAndReconcileHandoff(handoff)).resolves.toBe(0);
      } finally {
        vi.mocked(window.getComputedStyle).mockRestore();
      }
      expect(getChangesList()).toHaveLength(1);
    });

    it("keeps a swap between equal tokens until the source names the new one", async () => {
      await expect(verifyAgainst("var(--space-4)", tokenEdit(SPACE_4, SPACE_ALT))).resolves.toBe(0);
      clearActiveDraft();
      await expect(verifyAgainst("var(--space-alt)", tokenEdit(SPACE_4, SPACE_ALT))).resolves.toBe(1);
    });
  });

  it("retains a sent change if the page navigates during verification", async () => {
    const sent = styleChange("color", "rgb(255, 0, 0)");
    appendChange(sent);
    const handoff = snapshot(getChangesList());
    const authored = document.createElement("style");
    authored.textContent = '[data-cid="Card"] { color: rgb(255, 0, 0); }';
    document.head.prepend(authored);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      window.history.replaceState({}, "", "/other");
      callback(0);
      return 1;
    });

    expect(await verifyAndReconcileHandoff(handoff)).toBe(0);
    expect(getChangesList()).toEqual([sent]);
  });

  it("preserves a newer value for the same change key", async () => {
    const sent = styleChange("color", "rgb(255, 0, 0)");
    appendChange(sent);
    const handoff = snapshot(getChangesList());

    // A newer canonical record for the same key must not be mistaken for the dispatched snapshot.
    appendChange(styleChange("color", "rgb(0, 0, 255)"));

    const authored = document.createElement("style");
    authored.textContent = '[data-cid="Card"] { color: rgb(255, 0, 0); }';
    document.head.prepend(authored);

    await expect(verifyAndReconcileHandoff(handoff)).resolves.toBe(0);
    expect(getChangesList()).toMatchObject([{
      property: "color",
      rawValue: "rgb(0, 0, 255)",
    }]);
  });

  it("reconciles only the structural delete that is absent from its authored route", async () => {
    document.body.replaceChildren();
    const applied = addItem("0.1");
    const pending = addItem("0.2");
    createStructuralDelete(applied, "delete-applied");
    createStructuralDelete(pending, "delete-pending");
    applyStructuralProjection(document, getStructuralChanges());
    expect(isDeletePreview(applied)).toBe(true);
    expect(isDeletePreview(pending)).toBe(true);
    const handoff = snapshot([], getStructuralChanges());

    // The source applied only the first delete, so the page stops rendering that element.
    applied.remove();

    await expect(verifyAndReconcileHandoff(handoff)).resolves.toBe(1);
    expect(getStructuralChanges().map((change) => change.id)).toEqual(["delete-pending"]);
    expect(applied.isConnected).toBe(false);
    expect(isDeletePreview(pending)).toBe(true);

  });

  it("keeps a structural delete while a different route is active", async () => {
    window.history.replaceState({}, "", "/authored");
    document.body.replaceChildren();
    const target = addItem("0.1");
    const change = createStructuralDelete(target, "delete-other-route")!;
    applyStructuralProjection(document, getStructuralChanges());
    const handoff = snapshot([], getStructuralChanges());
    target.remove();
    window.history.replaceState({}, "", "/other");

    await expect(verifyAndReconcileHandoff(handoff)).resolves.toBe(0);
    expect(getStructuralChanges()).toEqual([change]);
  });

  it("keeps a structural delete when the same route has different navigation state", async () => {
    window.history.replaceState({ panel: "closed" }, "", "/authored#first");
    document.body.replaceChildren();
    const target = addItem("0.1");
    const change = createStructuralDelete(target, "delete-other-state")!;
    applyStructuralProjection(document, getStructuralChanges());
    const handoff = snapshot([], getStructuralChanges());
    target.remove();

    window.history.replaceState({ panel: "open" }, "", "/authored#second");

    await expect(verifyAndReconcileHandoff(handoff)).resolves.toBe(0);
    expect(getStructuralChanges()).toEqual([change]);
  });

  it("keeps a structural delete when the same route renders a different state", async () => {
    window.history.replaceState({}, "", "/authored");
    document.body.replaceChildren();
    const target = addItem("0.1");
    const change = createStructuralDelete(target, "delete-rendered-state")!;
    applyStructuralProjection(document, getStructuralChanges());
    const handoff = snapshot([], getStructuralChanges());
    const placeholder = Array.from(document.body.childNodes)
      .find((node): node is Comment => node.nodeType === node.COMMENT_NODE);
    placeholder?.remove();
    document.body.append(addItem("0.2"));

    await expect(verifyAndReconcileHandoff(handoff)).resolves.toBe(0);
    expect(getStructuralChanges()).toEqual([change]);
  });

  it("reconciles a nested delete when the surrounding rendered view is unchanged", async () => {
    window.history.replaceState({}, "", "/authored");
    // The frame attached in setup shows the previous URL.
    detachFrame();
    detachFrame = attachLoopbackFrame();
    const parent = document.createElement("section");
    parent.dataset.cid = "Card";
    parent.dataset.src = "src/Card.tsx:4:1";
    const target = document.createElement("button");
    target.dataset.cid = "RepeatedItem";
    target.dataset.src = "src/App.tsx:12:5";
    target.textContent = "0.1";
    parent.append(target);
    document.body.replaceChildren(parent);

    const change = createStructuralDelete(target, "delete-nested")!;
    applyStructuralProjection(document, getStructuralChanges());
    const handoff = snapshot([], getStructuralChanges());
    target.remove();

    await expect(verifyAndReconcileHandoff(handoff)).resolves.toBe(1);
    expect(getStructuralChanges()).toEqual([]);
  });

  it("verifies a style edit whose source site moved to another line", async () => {
    const card = movedCard("src/Card.tsx:9:3");
    document.body.replaceChildren(card);
    appendChange(movedStyleChange());
    const handoff = snapshot(getChangesList());
    const authored = document.createElement("style");
    authored.textContent = '[data-cid="Card"] { color: rgb(255, 0, 0); }';
    document.head.prepend(authored);

    await expect(verifyAndReconcileHandoff(handoff)).resolves.toBe(1);
    expect(getChangesList()).toEqual([]);
  });

  it("keeps a moved style edit when its authored evidence matches several lines", async () => {
    document.body.replaceChildren(movedCard("src/Card.tsx:9:3"), movedCard("src/Card.tsx:14:3"));
    appendChange(movedStyleChange());
    const handoff = snapshot(getChangesList());
    const authored = document.createElement("style");
    authored.textContent = '[data-cid="Card"] { color: rgb(255, 0, 0); }';
    document.head.prepend(authored);

    await expect(verifyAndReconcileHandoff(handoff)).resolves.toBe(0);
    expect(getChangesList()).toHaveLength(1);
  });

  it("keeps a structural delete whose element only moved to another line", async () => {
    document.body.replaceChildren();
    const target = addItem("0.1");
    const change = createStructuralDelete(target, "delete-moved")!;
    applyStructuralProjection(document, getStructuralChanges());
    const handoff = snapshot([], getStructuralChanges());
    target.dataset.src = "src/App.tsx:15:5";

    await expect(verifyAndReconcileHandoff(handoff)).resolves.toBe(0);
    expect(getStructuralChanges()).toEqual([change]);
  });

  it("keeps a structural delete whose element the source still renders", async () => {
    document.body.replaceChildren();
    const target = addItem("0.1");
    const change = createStructuralDelete(target, "delete-1")!;
    applyStructuralProjection(document, getStructuralChanges());
    expect(isDeletePreview(target)).toBe(true);
    const handoff = snapshot([], getStructuralChanges());

    // The source did not apply the delete, so lifting the preview returns the element.
    await expect(verifyAndReconcileHandoff(handoff)).resolves.toBe(0);
    expect(getStructuralChanges()).toEqual([change]);
    expect(isDeletePreview(target)).toBe(true);
  });
  it("reconciles an unwrap only once the source renders what it held directly in its parent", async () => {
    const tagged = (tag: string, src: string, ...children: (Node | string)[]): HTMLElement => {
      const element = document.createElement(tag);
      element.dataset.cid = "Pricing";
      element.dataset.src = src;
      element.append(...children);
      return element;
    };
    const group = tagged("div", "src/Pricing.tsx:41:5", tagged("h2", "src/Pricing.tsx:42:7", "Plans"), tagged("p", "src/Pricing.tsx:43:7", "Billed yearly"));
    document.body.replaceChildren(tagged("section", "src/Pricing.tsx:40:5", group));
    const change = createStructuralUnwrap(group, "unwrap-1")!;
    const handoff = snapshot([], getStructuralChanges());

    // The source still has the div, so lifting the preview puts the contents back inside it.
    await expect(verifyAndReconcileHandoff(handoff)).resolves.toBe(0);
    expect(getStructuralChanges()).toEqual([change]);

    // The agent removed it; every line below moved up.
    document.body.replaceChildren(tagged("section", "src/Pricing.tsx:40:5",
      tagged("h2", "src/Pricing.tsx:41:5", "Plans"), tagged("p", "src/Pricing.tsx:42:5", "Billed yearly")));
    await expect(verifyAndReconcileHandoff(handoff)).resolves.toBe(1);
    expect(getStructuralChanges()).toEqual([]);
  });
});

describe("wrap verification", () => {
  const wrap: StructuralWrap = {
    id: "wrap-1",
    kind: "wrap",
    targets: [
      {
        target: { sourceSite: { cid: "Pricing", src: "src/Pricing.tsx:42:7" }, locator: { kind: "evidence", occurrence: 0, props: null, text: "Starter", ariaLabel: null } },
        name: "article",
        site: "src/Pricing.tsx:42:7",
      },
      {
        target: { sourceSite: { cid: "Pricing", src: "src/Pricing.tsx:45:7" }, locator: { kind: "evidence", occurrence: 0, props: null, text: "Pro", ariaLabel: null } },
        name: "article",
        site: "src/Pricing.tsx:45:7",
      },
    ],
    parent: { sourceSite: { cid: "Pricing", src: "src/Pricing.tsx:40:5" }, locator: { kind: "evidence", occurrence: 0, props: null, text: "Plans Starter Pro", ariaLabel: null } },
    parentTag: "section",
  };
  const display = wrapperStyleRecord("wrap-1", { property: "display", value: "flex", oldRawValue: "block" });

  function tagged(tag: string, src: string, text = ""): HTMLElement {
    const element = document.createElement(tag);
    element.dataset.cid = "Pricing";
    element.dataset.src = src;
    if (text) element.textContent = text;
    return element;
  }

  /** The page after the agent wrapped both cards; an added import moved every line down by one. */
  function writtenByAgent(wrapperStyle = "display: flex"): HTMLElement {
    const section = tagged("section", "src/Pricing.tsx:41:5");
    const wrapper = tagged("div", "src/Pricing.tsx:43:7");
    wrapper.setAttribute("style", wrapperStyle);
    wrapper.append(tagged("article", "src/Pricing.tsx:44:9", "Starter"), " ", tagged("article", "src/Pricing.tsx:47:9", "Pro"));
    section.append(tagged("h2", "src/Pricing.tsx:42:7", "Plans"), " ", wrapper);
    document.body.replaceChildren(section);
    return wrapper;
  }

  beforeEach(() => {
    document.body.replaceChildren();
  });

  it("verifies a wrap and its wrapper's styles together once the agent has written them, though every line moved", () => {
    writtenByAgent();

    const verified = verifiedWraps([wrap], [display], { changes: [display], structuralChanges: [wrap] }, document);

    expect([...verified.structuralIds]).toEqual(["wrap-1"]);
    expect(verified.changeKeys.size).toBe(1);
  });

  it("stays pending while the elements are not wrapped or the wrapper paints something else", () => {
    const section = tagged("section", "src/Pricing.tsx:40:5");
    section.append(tagged("h2", "src/Pricing.tsx:41:7", "Plans"), tagged("article", "src/Pricing.tsx:42:7", "Starter"), tagged("article", "src/Pricing.tsx:45:7", "Pro"));
    document.body.replaceChildren(section);
    expect(verifiedWraps([wrap], [display], { changes: [display], structuralChanges: [wrap] }, document).structuralIds.size).toBe(0);

    writtenByAgent("display: block");
    expect(verifiedWraps([wrap], [display], { changes: [display], structuralChanges: [wrap] }, document).structuralIds.size).toBe(0);
  });

  it("stays pending while a newer wrapper style or another change still addresses the wrapper", () => {
    writtenByAgent();
    const newer = wrapperStyleRecord("wrap-1", { property: "padding-top", value: "8px", oldRawValue: "0px" });
    expect(verifiedWraps([wrap], [display], { changes: [display, newer], structuralChanges: [wrap] }, document).structuralIds.size).toBe(0);

    const moveInto: StructuralChange = {
      id: "move-1",
      kind: "move",
      target: { sourceSite: { cid: "Pricing", src: "src/Pricing.tsx:41:7" }, locator: { kind: "evidence", occurrence: 0, props: null, text: "Plans" } },
      source: { parent: wrap.parent },
      destination: { parent: { sourceSite: { cid: WRAPPER_CID, src: wrapperSource("wrap-1") }, locator: { kind: "evidence", occurrence: 0, props: null, text: null } }, before: null },
      presentation: { sourceParentTag: "section", destinationParentTag: "div", fromIndex: 0, toIndex: 2 },
    };
    expect(verifiedWraps([wrap], [display], { changes: [display], structuralChanges: [wrap, moveInto] }, document).structuralIds.size).toBe(0);
  });

  it("finds a single wrapped element by its tag when the new wrapper shows the same copy", () => {
    const single: StructuralWrap = { ...wrap, targets: [wrap.targets[0]!], parent: { ...wrap.parent, locator: { ...wrap.parent.locator, text: "Plans Starter" } } };
    const section = tagged("section", "src/Pricing.tsx:41:5");
    const wrapper = tagged("div", "src/Pricing.tsx:43:7");
    wrapper.style.display = "flex";
    wrapper.append(tagged("article", "src/Pricing.tsx:44:9", "Starter"));
    section.append(tagged("h2", "src/Pricing.tsx:42:7", "Plans"), " ", wrapper);
    document.body.replaceChildren(section);

    expect([...verifiedWraps([single], [display], { changes: [display], structuralChanges: [single] }, document).structuralIds]).toEqual(["wrap-1"]);
  });

  it("never verifies a wrapper's style on its own", () => {
    writtenByAgent();
    expect(verifiedChangeKeys([display], document).size).toBe(0);
  });
});
