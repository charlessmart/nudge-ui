// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { verifyManagedStyleProjection } from "./managedStyleProjection.ts";
import type { ElementChangeRecord } from "./types.ts";

function edit(rawValue: string, property = "color"): ElementChangeRecord {
  return {
    cid: "Card",
    file: "src/Card.tsx",
    line: 1,
    selector: '[data-cid="Card"]',
    property,
    oldToken: null,
    newToken: null,
    rawValue,
    source: { file: "src/Card.tsx", line: 1, component: "Card" },
  };
}

function addStyle(css: string): HTMLStyleElement {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  return style;
}

const verify = (change: ElementChangeRecord) => verifyManagedStyleProjection(change, null, document);

describe("verifyManagedStyleProjection", () => {
  let probes: MockInstance<typeof document.createElement>;

  beforeEach(() => {
    document.body.innerHTML = '<div id="list"><p data-cid="Card"></p><p data-cid="Card"></p><p data-cid="Card"></p></div>';
    addStyle('[data-cid="Card"] { color: red; }');
    probes = vi.spyOn(document, "createElement");
  });

  afterEach(() => {
    probes.mockRestore();
    document.head.innerHTML = "";
    document.body.innerHTML = "";
  });

  it("asks once for elements that show the same value", () => {
    expect(verify(edit("red"))?.status).toBe("applied");
    expect(probes).toHaveBeenCalledTimes(1);
  });

  it("still finds the one element that shows something else", () => {
    addStyle("p.lost:last-child { color: blue; }");
    document.querySelector("p:last-child")!.classList.add("lost");
    expect(verify(edit("red"))).toMatchObject({ status: "conflict", reason: "higher-specificity" });
  });

  it("checks again after page CSS changes", () => {
    const change = edit("red");
    verify(change);
    addStyle("p[data-cid] { color: blue; }");
    expect(verify(change)?.status).toBe("conflict");
  });

  it("checks again after a class makes another rule match", () => {
    addStyle(".open p[data-cid] { color: blue; }");
    const change = edit("red");
    expect(verify(change)?.status).toBe("applied");
    document.getElementById("list")!.classList.add("open");
    expect(verify(change)?.status).toBe("conflict");
  });

  it("asks under each parent for a value that depends on the parent", () => {
    document.head.innerHTML = "";
    addStyle('[data-cid="Card"] { width: 50%; }');
    probes.mockClear();
    document.body.insertAdjacentHTML("beforeend", '<div><p data-cid="Card"></p></div>');
    verify(edit("50%", "width"));
    expect(probes).toHaveBeenCalledTimes(2);
  });

  it("asks once for each value a token has among the parents", () => {
    document.body.innerHTML = ["red", "red", "blue"]
      .map((brand) => `<div style="--brand: ${brand}"><p data-cid="Card"></p></div>`).join("");
    document.head.innerHTML = "";
    addStyle('[data-cid="Card"] { color: var(--brand); }');
    probes.mockClear();
    verify(edit("var(--brand)"));
    expect(probes).toHaveBeenCalledTimes(2);
  });
});
