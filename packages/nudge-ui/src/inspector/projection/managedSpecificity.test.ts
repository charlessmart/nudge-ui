// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeManagedSheet, rulesToCssText, writeManagedStylesheet, type StyleRule } from "./managedStylesheet.ts";
import { boostManagedStylesheet } from "./managedSpecificity.ts";
import { componentSiteSelector } from "../selection/sourceSite.ts";
import { disposeBrowserCssInspection } from "../inspection/browserCssInspectionRegistry.ts";
import { collectRules, disposeDocumentResolution } from "../tokens/resolution/cssomCollector.ts";

function applyRules(rules: StyleRule[]): void {
  writeManagedStylesheet(document, rulesToCssText(rules));
}

function getManagedSheetText(): string {
  const sheet = (document.getElementById("nudge-ui-styles") as HTMLStyleElement | null)?.sheet;
  return sheet ? Array.from(sheet.cssRules, (rule) => rule.cssText.replace(/\{/g, "{ ").replace(/\}/g, " }")).join("\n") : "";
}

const TARGET = '[data-cid="Button"][data-src="src/App.tsx:1:1"]';
const BOOST = ":not([data-nudge-ui-boost])";

function siteCss(css: string): void {
  const style = document.createElement("style");
  style.setAttribute("data-test", "site");
  style.textContent = css;
  document.head.prepend(style);
}

describe("managed rule specificity", () => {
  beforeEach(() => {
    document.body.innerHTML = '<div class="landing"><a class="button" id="cta" data-cid="Button" data-src="src/App.tsx:1:1"></a></div>';
  });

  afterEach(() => {
    removeManagedSheet();
    document.head.querySelectorAll('[data-test="site"], #renderer').forEach((node) => node.remove());
    document.body.innerHTML = "";
    disposeBrowserCssInspection(document);
  });

  it("ties a stronger author rule for the same property", () => {
    siteCss(".button, .landing a.button { box-shadow: inset 0 0 0 1px red; }");
    applyRules([{ selector: TARGET, declarations: { "box-shadow": "0 0 0 1px red" } }]);
    expect(getManagedSheetText()).toBe(`${TARGET}${BOOST} { box-shadow: 0 0 0 1px red; }`);
  });

  it("lets the later of two edits win when the page makes the first one stronger", () => {
    siteCss("[data-nudge-def].button, .landing a.button { color: red; }");
    document.getElementById("cta")!.setAttribute("data-nudge-def", "src/Button.tsx:2:3");
    applyRules([
      { selector: componentSiteSelector("src/Button.tsx:2:3"), declarations: { color: "blue" } },
      { selector: TARGET, declarations: { color: "green" } },
    ]);
    expect(getComputedStyle(document.getElementById("cta")!).color).toBe("rgb(0, 128, 0)");
  });

  it("outranks an id rule in a stylesheet the page may not read", () => {
    siteCss(".button { color: red; }");
    const sheet = document.querySelector<HTMLStyleElement>('[data-test="site"]')!.sheet!;
    Object.defineProperty(sheet, "cssRules", { configurable: true, get() { throw new DOMException("cross-origin", "SecurityError"); } });
    applyRules([{ selector: TARGET, declarations: { color: "blue" } }]);
    expect(getManagedSheetText()).toMatch(/:not\(#[^)]+\).*:not\(#[^)]+\)/);
  });

  describe("page CSS that arrives after an edit", () => {
    function lateCss(css: string, parent: Element = document.head): HTMLStyleElement {
      const style = document.createElement("style");
      style.setAttribute("data-test", "site");
      style.textContent = css;
      parent.appendChild(style);
      return style;
    }

    function managedSheetFollowsPageCss(): boolean {
      const managed = document.getElementById("nudge-ui-styles");
      const sheets = Array.from(document.querySelectorAll('[data-test="site"]'));
      return managed !== null && sheets.every((sheet) => sheet.compareDocumentPosition(managed) & Node.DOCUMENT_POSITION_FOLLOWING);
    }

    const nextFrame = () => new Promise((resolve) => setTimeout(resolve, 50));

    it("moves the managed sheet after it, so a tie still goes to the edit", async () => {
      applyRules([{ selector: TARGET, declarations: { color: "blue" } }]);
      lateCss('[data-cid="Button"][data-src] { color: red; }');
      await nextFrame();

      expect(managedSheetFollowsPageCss()).toBe(true);
      expect(getManagedSheetText()).toBe(`${TARGET} { color: blue; }`);
      expect(getComputedStyle(document.getElementById("cta")!).color).toBe("rgb(0, 0, 255)");
    });

    it("raises the sheet again when the late rule outranks it", async () => {
      applyRules([{ selector: TARGET, declarations: { color: "blue" } }]);
      lateCss(".landing a.button.button { color: red; }");
      await nextFrame();

      expect(getManagedSheetText()).toBe(`${TARGET}${BOOST}${BOOST} { color: blue; }`);
    });

    it("sees a stylesheet inserted inside a wrapper", async () => {
      applyRules([{ selector: TARGET, declarations: { color: "blue" } }]);
      const wrapper = document.createElement("div");
      wrapper.setAttribute("data-test", "site");
      wrapper.innerHTML = "<style>.landing a.button.button { color: red; }</style>";
      document.body.appendChild(wrapper);
      await nextFrame();

      expect(getManagedSheetText()).toBe(`${TARGET}${BOOST}${BOOST} { color: blue; }`);
    });

    it("stays out of the page's own markup when following a stylesheet a component renders", async () => {
      applyRules([{ selector: TARGET, declarations: { color: "blue" } }]);
      const root = document.createElement("div");
      root.innerHTML = '<section class="route"><style data-test="site">.landing a.button.button { color: red; }</style></section>';
      document.body.appendChild(root);
      await nextFrame();

      expect(managedSheetFollowsPageCss()).toBe(true);
      root.querySelector(".route")!.remove();
      await nextFrame();
      expect(document.getElementById("nudge-ui-styles")?.isConnected).toBe(true);
      root.remove();
    });

    it("puts the sheet back when the page removes it", async () => {
      applyRules([{ selector: TARGET, declarations: { color: "blue" } }]);
      document.getElementById("nudge-ui-styles")!.remove();
      await nextFrame();

      expect(getManagedSheetText()).toBe(`${TARGET} { color: blue; }`);
    });

    it("raises the sheet when a stylesheet's rules arrive after it was inserted", async () => {
      applyRules([{ selector: TARGET, declarations: { color: "blue" } }]);
      const pending = lateCss("");
      await nextFrame();
      expect(getManagedSheetText()).toBe(`${TARGET} { color: blue; }`);
      collectRules(document);

      pending.sheet!.insertRule(".landing a.button.button { color: red; }");
      pending.dispatchEvent(new Event("load"));
      await nextFrame();

      expect(getManagedSheetText()).toBe(`${TARGET}${BOOST}${BOOST} { color: blue; }`);
    });

    it("keeps watching after the inspection session is disposed", async () => {
      applyRules([{ selector: TARGET, declarations: { color: "blue" } }]);
      disposeBrowserCssInspection(document);
      disposeDocumentResolution(document);
      lateCss(".landing a.button.button { color: red; }");
      await nextFrame();

      expect(getManagedSheetText()).toBe(`${TARGET}${BOOST}${BOOST} { color: blue; }`);
    });
  });

  describe("page state that changes after an edit", () => {
    const nextFrame = () => new Promise((resolve) => setTimeout(resolve, 50));

    it("raises the sheet when an ancestor's class makes a stronger rule match", async () => {
      siteCss(".landing.open a.button { color: red; }");
      applyRules([{ selector: TARGET, declarations: { color: "blue" } }]);
      expect(getManagedSheetText()).toBe(`${TARGET} { color: blue; }`);

      document.querySelector(".landing")!.classList.add("open");
      await nextFrame();

      expect(getManagedSheetText()).toBe(`${TARGET}${BOOST}${BOOST} { color: blue; }`);
    });

    it("raises the sheet when the element's data-state makes a stronger rule match", async () => {
      siteCss('.landing .button[data-state="open"] { color: red; }');
      applyRules([{ selector: TARGET, declarations: { color: "blue" } }]);

      document.getElementById("cta")!.setAttribute("data-state", "open");
      await nextFrame();

      expect(getManagedSheetText()).toBe(`${TARGET}${BOOST} { color: blue; }`);
    });

    it("raises the sheet for an element that mounts after the edit with a stronger rule", async () => {
      siteCss(".landing.open a.button { color: red; }");
      applyRules([{ selector: TARGET, declarations: { color: "blue" } }]);

      document.body.innerHTML = '<div class="landing open"><a class="button" id="cta" data-cid="Button" data-src="src/App.tsx:1:1"></a></div>';
      await nextFrame();

      expect(getManagedSheetText()).toBe(`${TARGET}${BOOST}${BOOST} { color: blue; }`);
    });
  });

  it("raises earlier edits again when the next edit is written", () => {
    siteCss(".landing.open a.button { color: red; }");
    const color = { selector: TARGET, declarations: { color: "blue" } };
    applyRules([color]);
    const page = document.querySelector<HTMLStyleElement>('[data-test="site"]')!.sheet!;
    page.insertRule(".landing a.button { color: green; }");
    applyRules([color, { selector: TARGET, declarations: { width: "1px" } }]);
    expect(getManagedSheetText()).toContain(`${TARGET}${BOOST} { color: blue; }`);

    document.querySelector(".landing")!.classList.add("open");
    applyRules([color, { selector: TARGET, declarations: { width: "2px" } }]);
    expect(getManagedSheetText()).toContain(`${TARGET}${BOOST}${BOOST} { color: blue; }`);

    document.body.innerHTML = '<div id="late"><a data-cid="Button" data-src="src/App.tsx:1:1"></a></div>';
    page.insertRule("#late a { color: green; }");
    applyRules([color, { selector: TARGET, declarations: { width: "3px" } }]);
    expect(getManagedSheetText()).toContain(`${TARGET}:not(#nudge-ui-boost) { color: blue; }`);
  });

  it("wins over an important author rule for the same property", () => {
    siteCss(".landing a.button { color: red !important; }");
    applyRules([{ selector: TARGET, declarations: { color: "blue" } }]);
    expect(getManagedSheetText()).toBe(`${TARGET}${BOOST} { color: blue !important; }`);
  });

  it("leaves the selector alone when it already wins or the property differs", () => {
    siteCss("a.button { box-shadow: none; } .landing a.button { color: red; }");
    applyRules([{ selector: TARGET, declarations: { "box-shadow": "0 0 0 1px red" } }]);
    expect(getManagedSheetText()).toBe(`${TARGET} { box-shadow: 0 0 0 1px red; }`);
  });

  it("treats a shorthand as competing with its longhands", () => {
    siteCss(".landing a.button { background: red; }");
    applyRules([{ selector: TARGET, declarations: { "background-color": "blue" } }]);
    expect(getManagedSheetText()).toContain(`${TARGET}${BOOST} {`);
  });

  it("ignores interaction-state rules for a base edit but counts them for that state", () => {
    siteCss(".landing a.button:hover { color: red; }");
    applyRules([{ selector: TARGET, declarations: { color: "blue" } }]);
    expect(getManagedSheetText()).toBe(`${TARGET} { color: blue; }`);
    applyRules([{ selector: `${TARGET}:hover`, declarations: { color: "blue" } }]);
    expect(getManagedSheetText()).toBe(`${TARGET}:hover${BOOST} { color: blue; }`);
  });

  it("leaves a property alone when only another property's author rule is important", () => {
    siteCss(".landing a.button { background: red !important; }");
    applyRules([{ selector: TARGET, declarations: { color: "blue" } }]);
    expect(getManagedSheetText()).toBe(`${TARGET} { color: blue; }`);
  });

  it("does not raise a base edit over an important interaction-state rule", () => {
    siteCss(".landing a.button:hover { color: red !important; }");
    applyRules([{ selector: TARGET, declarations: { color: "blue" } }]);
    expect(getManagedSheetText()).toBe(`${TARGET} { color: blue; }`);
  });

  it("adds an ID-weight boost for ID selectors", () => {
    siteCss("#cta { color: red; }");
    applyRules([{ selector: TARGET, declarations: { color: "blue" } }]);
    expect(getManagedSheetText()).toBe(`${TARGET}:not(#nudge-ui-boost) { color: blue; }`);
  });

  it("raises serialized Canvas CSS in place", () => {
    siteCss(".landing a.button { color: red; }");
    const renderer = document.createElement("style");
    renderer.id = "renderer";
    renderer.textContent = `@media screen { ${TARGET} { color: blue; } }`;
    document.head.appendChild(renderer);
    boostManagedStylesheet(document, renderer.sheet!);
    const media = renderer.sheet!.cssRules[0] as CSSMediaRule;
    expect((media.cssRules[0] as CSSStyleRule).selectorText).toBe(`${TARGET}${BOOST}`);
  });
});
