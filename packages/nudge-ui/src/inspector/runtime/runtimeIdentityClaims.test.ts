// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import type { ElementChangeRecord } from "../changes/types.ts";
import type { TextContentChangeRecord } from "../changes/editModel.ts";
import {
  applyRuntimeIdentityClaims,
  collectRuntimeIdentityClaims,
  type RuntimeIdentityClaim,
} from "./runtimeIdentityClaims.ts";
import { installLazyRuntimeIdentity, normalizeRuntimeText, runtimeDomPath } from "./staticHtmlRuntimeIdentity.ts";

const PAGE = [
  "<main class=\"hero\"><h1 class=\"title\">Charles Smart.</h1>",
  "<p class=\"intro\">From dragging prototyping noodles</p>",
  "<p class=\"intro\">Currently designing AI tools</p></main>",
].join("");

function claimFor(element: HTMLElement, cid: string, src: string | null): RuntimeIdentityClaim {
  return {
    cid,
    src,
    tagName: element.tagName.toLowerCase(),
    text: normalizeRuntimeText(element.textContent),
    props: null,
    ariaLabel: null,
    domPath: runtimeDomPath(element),
    elementId: null,
  };
}

/** Captures claims on one page load, then simulates a reload of the same markup. */
function claimsAfterReload(select: (doc: Document) => HTMLElement, cid = "nudge-ui-runtime-7"): RuntimeIdentityClaim[] {
  document.body.innerHTML = PAGE;
  const claims = [claimFor(select(document), cid, "nudge-ui:unknown:7")];
  document.body.innerHTML = PAGE;
  return claims;
}

const flushMutations = () => new Promise((resolve) => setTimeout(resolve, 0));

let dispose: (() => void) | undefined;
afterEach(() => {
  applyRuntimeIdentityClaims(document, []);
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
});

describe("runtime identity claims", () => {
  it("re-attaches a saved identity to its element after a reload", () => {
    const heading = (doc: Document) => doc.querySelector<HTMLElement>("h1")!;
    applyRuntimeIdentityClaims(document, claimsAfterReload(heading));

    expect(heading(document).getAttribute("data-cid")).toBe("nudge-ui-runtime-7");
    expect(heading(document).getAttribute("data-src")).toBe("nudge-ui:unknown:7");
  });

  it("never hands a saved identity to whichever element is hovered first", () => {
    const second = (doc: Document) => doc.querySelectorAll<HTMLElement>("p")[1]!;
    const claims = claimsAfterReload(second, "nudge-ui-runtime-1");
    dispose = installLazyRuntimeIdentity();
    // Hovering tags the heading, its ancestors, and its siblings before the saved edits arrive.
    document.querySelector("h1")!.dispatchEvent(new Event("pointerover", { bubbles: true }));
    expect(document.querySelector('[data-cid="nudge-ui-runtime-1"]')).toBeNull();

    applyRuntimeIdentityClaims(document, claims);

    expect(document.querySelectorAll('[data-cid="nudge-ui-runtime-1"]')).toHaveLength(1);
    expect(second(document).getAttribute("data-cid")).toBe("nudge-ui-runtime-1");
  });

  it("leaves a claim unattached when several elements match its evidence", () => {
    document.body.innerHTML = "<ul><li>Item</li><li>Item</li></ul>";
    const claim = claimFor(document.querySelector("li")!, "nudge-ui-runtime-3", null);

    applyRuntimeIdentityClaims(document, [claim]);

    expect(document.querySelector("[data-cid]")).toBeNull();
  });

  it("does not take an element that already has authored identity", () => {
    const heading = (doc: Document) => doc.querySelector<HTMLElement>("h1")!;
    const claims = claimsAfterReload(heading);
    heading(document).setAttribute("data-cid", "Heading");

    applyRuntimeIdentityClaims(document, claims);

    expect(heading(document).getAttribute("data-cid")).toBe("Heading");
  });

  it("re-attaches when the page replaces the element, as hydration does", async () => {
    const heading = (doc: Document) => doc.querySelector<HTMLElement>("h1")!;
    applyRuntimeIdentityClaims(document, claimsAfterReload(heading));
    expect(heading(document).hasAttribute("data-cid")).toBe(true);

    document.body.innerHTML = PAGE;
    await flushMutations();

    expect(heading(document).getAttribute("data-cid")).toBe("nudge-ui-runtime-7");
  });

  it("attaches despite changed text when the DOM path is unique", () => {
    document.body.innerHTML = "<footer><time class=\"clock\">It's 1:18pm</time></footer>";
    const claim = claimFor(document.querySelector("time")!, "nudge-ui-runtime-4", null);
    document.querySelector("time")!.textContent = "It's 1:19pm";

    applyRuntimeIdentityClaims(document, [claim]);

    expect(document.querySelector("time")!.getAttribute("data-cid")).toBe("nudge-ui-runtime-4");
  });

  it("prefers the element whose text still matches when the DOM path alone is ambiguous", () => {
    document.body.innerHTML = "<ul><li>Item</li><li>Other</li></ul>";
    const claim = claimFor(document.querySelectorAll("li")[1]!, "nudge-ui-runtime-5", null);

    applyRuntimeIdentityClaims(document, [claim]);

    expect(document.querySelectorAll("li")[1]!.getAttribute("data-cid")).toBe("nudge-ui-runtime-5");
  });

  it("re-attaches to the copy on screen when a responsive layout keeps a hidden copy of the same markup", () => {
    const tile = "<a class=\"tile\"><div class=\"surface\"><div class=\"label\"><span>Photos</span></div></div></a>";
    document.body.innerHTML = `<div class="desktop">${tile}</div><div class="mobile" hidden>${tile}</div>`;
    const shown = document.querySelector("span")!;
    // jsdom lays nothing out; only the copy on screen has boxes in a browser.
    Object.defineProperty(shown, "getClientRects", { value: () => [new DOMRect(0, 0, 40, 20)] });

    applyRuntimeIdentityClaims(document, [claimFor(shown, "nudge-ui-runtime-8", null)]);

    expect(shown.getAttribute("data-cid")).toBe("nudge-ui-runtime-8");
  });

  describe("an element the app remounts", () => {
    const prompt = (text: string, variant: string) => [
      "<main class=\"ds-a1b2c3d4e\"><section class=\"ds-k9x8w7v6u\">",
      `<div class="ds-b1394h5ia ${variant}" contenteditable>${text}</div>`,
      "<button class=\"ds-q5r6s7t8u\">Generate</button></section></main>",
    ].join("");

    it("re-attaches when its text and a hashed atomic class changed but its structure is unique", async () => {
      document.body.innerHTML = prompt("Hello there", "ds-p0x1y2z3a");
      const claim = claimFor(document.querySelector("div")!, "nudge-ui-runtime-8", "nudge-ui:unknown:8");
      applyRuntimeIdentityClaims(document, [claim]);

      document.body.innerHTML = prompt("Hello there, welcome to the session", "ds-p9m8n7b6v");
      await flushMutations();

      expect(document.querySelector("div")!.getAttribute("data-cid")).toBe("nudge-ui-runtime-8");
    });

    it("re-attaches when a CSS-module hash in an ancestor changed", async () => {
      document.body.innerHTML = '<section class="_panel_x7f3k_1"><p class="_lede_x7f3k_4">Draft one</p><span>x</span></section>';
      const claim = claimFor(document.querySelector("p")!, "nudge-ui-runtime-9", null);
      applyRuntimeIdentityClaims(document, [claim]);

      document.body.innerHTML = '<section class="_panel_q2w3e_1"><p class="_lede_q2w3e_4">Draft two</p><span>x</span></section>';
      await flushMutations();

      expect(document.querySelector("p")!.getAttribute("data-cid")).toBe("nudge-ui-runtime-9");
    });

    // React 19.1+ formats `useId` as `_r_18_` (server `_R_…_`); app.envato.com's prompt box region carries one.
    it.each([
      ["_r_18_", "_r_3c_"],
      ["_R_4kq_", "_R_9ab_"],
    ])("re-attaches when an ancestor's React 19 useId changed from %s to %s", async (before, after) => {
      const region = (id: string, text: string) => [
        `<div id="${id}" class="ds-b1394h4re _editorRegion_o71rf_114">`,
        `<div class="ds-b1394h5cs ds-b1394h5n6 ds-b1394h67y"><div contenteditable>${text}</div></div></div>`,
      ].join("");
      document.body.innerHTML = region(before, "");
      const claim = claimFor(document.querySelector<HTMLElement>(`[id="${before}"] > div`)!, "nudge-ui-runtime-12", null);
      applyRuntimeIdentityClaims(document, [claim]);

      document.body.innerHTML = region(after, "a cat");
      await flushMutations();

      expect(document.querySelector(`[id="${after}"] > div`)!.getAttribute("data-cid")).toBe("nudge-ui-runtime-12");
    });

    it("stays unattached when an ancestor's authored id changed", async () => {
      document.body.innerHTML = '<div id="checkout"><p class="total">$10</p></div>';
      const claim = claimFor(document.querySelector("p")!, "nudge-ui-runtime-13", null);
      applyRuntimeIdentityClaims(document, [claim]);

      document.body.innerHTML = '<div id="cart"><p class="total">$10</p></div>';
      await flushMutations();

      expect(document.querySelector("[data-cid]")).toBeNull();
    });

    it("stays unattached when several remounted elements match equally and none has its text", async () => {
      document.body.innerHTML = '<ul class="list"><li class="item">One</li><li class="item">Two</li></ul>';
      const claim = claimFor(document.querySelector("li")!, "nudge-ui-runtime-10", null);
      applyRuntimeIdentityClaims(document, [claim]);

      document.body.innerHTML = '<ul class="list"><li class="item">Three</li><li class="item">Four</li></ul>';
      await flushMutations();

      expect(document.querySelector("[data-cid]")).toBeNull();
    });

    it("stays unattached when a semantic class differs", async () => {
      document.body.innerHTML = '<div class="card"><p class="price">$10</p></div>';
      const claim = claimFor(document.querySelector("p")!, "nudge-ui-runtime-11", null);
      applyRuntimeIdentityClaims(document, [claim]);

      document.body.innerHTML = '<div class="card"><p class="caption">$12</p></div>';
      await flushMutations();

      expect(document.querySelector("[data-cid]")).toBeNull();
    });

    it("keeps checking refreshed facts when an old path and text match several elements", async () => {
      document.body.innerHTML = '<ul class="list"><li class="item">Old</li></ul>';
      applyRuntimeIdentityClaims(document, [claimFor(document.querySelector("li")!, "nudge-ui-runtime-14", null)]);

      // The remount changes text and class; its refreshed facts record that.
      document.body.innerHTML = '<ul class="list"><li class="item active">New</li></ul>';
      await flushMutations();
      expect(document.querySelector(".active")!.getAttribute("data-cid")).toBe("nudge-ui-runtime-14");

      // Two copies match the stale path and text; only the refreshed facts single out one element.
      document.body.innerHTML = '<ul class="list"><li class="item">Old</li><li class="item">Old</li><li class="item active">New</li></ul>';
      await flushMutations();
      expect(document.querySelector(".active")!.getAttribute("data-cid")).toBe("nudge-ui-runtime-14");
    });
  });

  it("collects claims from saved style and text edits", () => {
    const style: ElementChangeRecord = {
      cid: "nudge-ui-runtime-7",
      file: "",
      line: 0,
      selector: '[data-cid="nudge-ui-runtime-7"][data-src="nudge-ui:unknown:7"]',
      property: "font-weight",
      oldToken: null,
      newToken: null,
      rawValue: "700",
      source: { file: "", line: 0, component: "" },
      runtimeEvidence: { reason: "unannotated", tagName: "h1", text: "Renamed", props: null, ariaLabel: null, domPath: "main.hero > h1.title", elementId: null },
    };
    const text: TextContentChangeRecord = {
      kind: "text-content",
      id: "text-1",
      target: {
        sourceSite: { cid: "nudge-ui-runtime-7", src: "nudge-ui:unknown:7" },
        occurrence: 0,
        props: null,
        ariaLabel: null,
        beforeText: "Charles  Smart.",
        tagName: "h1",
      },
      source: { file: "page.html", line: 1, column: 1, component: "" },
      selector: '[data-cid="nudge-ui-runtime-7"]',
      before: "Charles  Smart.",
      after: "Renamed",
      authoredAs: "literal",
    };
    const authored: ElementChangeRecord = { ...style, cid: "Heading", selector: '[data-cid="Heading"]' };

    expect(collectRuntimeIdentityClaims({ changes: [style, text, authored], structuralChanges: [] })).toEqual([{
      cid: "nudge-ui-runtime-7",
      src: "nudge-ui:unknown:7",
      tagName: "h1",
      // The page renders the pre-edit text, not the text captured after the preview.
      text: "Charles Smart.",
      props: null,
      ariaLabel: null,
      domPath: "main.hero > h1.title",
      elementId: null,
    }]);
  });
});
