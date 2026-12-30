// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act, createElement } from "react";
import type { TokenEntry } from "../../css/model/index.ts";
import { getChangeRecords, resetPendingRules } from "../tokens/editActions.ts";
import { BoxShadowEditor } from "./BoxShadowEditor.tsx";
import { makeSelected, mount, type MountHandle } from "./_testUtils.ts";

const raised: TokenEntry = { name: "--shadow-raised", value: "0 1px 2px #000, 0 4px 8px #000", source: "theme.css:1" };
const accent: TokenEntry = { name: "--accent", value: "#f00", source: "theme.css:2" };

let handle: MountHandle | undefined;

afterEach(() => {
  handle?.unmount();
  handle = undefined;
  resetPendingRules();
  document.body.replaceChildren();
});

function open(boxShadow: string, localValues?: Record<string, string>): HTMLElement {
  const { selected } = makeSelected();
  handle = mount(createElement(BoxShadowEditor, {
    element: selected,
    entries: [raised, accent, { name: "--ring-width", value: "2px", source: "theme.css:3" }],
    tokenRows: [{
      property: "box-shadow", tokenName: null, declaredValue: boxShadow, resolvedValue: boxShadow,
      localValues, confidence: "unknown", evidence: { selector: ".card", reason: "" },
    }],
  }));
  return handle.host;
}

const click = (host: HTMLElement, name: string): void => act(() => host.querySelector<HTMLElement>(`[data-test="${name}"]`)!.click());
const rows = (host: HTMLElement): number => host.querySelectorAll(".box-shadow-editor__layer").length;
const lastValue = () => getChangeRecords().at(-1);

describe("BoxShadowEditor tokens", () => {
  it("shows a token of several layers as one chip, and expands it when detached", () => {
    const host = open("var(--shadow-raised)");
    expect(rows(host)).toBe(1);
    expect(host.querySelector('[data-test="token-chip"]')?.textContent).toContain("--shadow-raised");

    click(host, "delink-btn");
    expect(rows(host)).toBe(2);
    expect(lastValue()).toMatchObject({ rawValue: "0 1px 2px 0 #000, 0 4px 8px 0 #000", oldToken: { name: "--shadow-raised" } });
  });

  it("stacks a new shadow on a token without detaching it", () => {
    const host = open("var(--shadow-raised)");
    click(host, "add-shadow");
    expect(rows(host)).toBe(2);
    expect(lastValue()).toMatchObject({ rawValue: "var(--shadow-raised), 0 2px 3px 0 rgb(0 0 0 / 20%)" });
    click(host, "remove-shadow-1");
    expect(rows(host)).toBe(1);
    expect(host.querySelector('[data-test="token-chip"]')?.textContent).toContain("--shadow-raised");
  });

  it("keeps a color token inside a layer that is not a shadow token", () => {
    const host = open("0 0 0 1px var(--accent), var(--shadow-raised)");
    expect(rows(host)).toBe(2);
    expect(host.querySelector('[data-test="shadow-0-0"]')).not.toBeNull();
  });

  it("finds the tokens behind a component's own variables", () => {
    const host = open("0 0 0 var(--w) var(--c)", { "--w": "var(--ring-width)", "--c": "var(--accent)" });
    expect(rows(host)).toBe(1);
    expect([...host.querySelectorAll('[data-test="token-chip"]')].map((chip) => chip.textContent)).toEqual(["2", "--accent"]);
  });

  it("leaves out placeholder layers that paint nothing", () => {
    const { selected } = makeSelected();
    handle = mount(createElement(BoxShadowEditor, {
      element: selected,
      entries: [
        { name: "--tw-ring-shadow", value: "0 0 #0000", source: "tailwind.css:1" },
        { name: "--tw-shadow", value: "0 4px 6px -4px rgb(0 0 0 / 0.1)", source: "tailwind.css:2" },
      ],
      tokenRows: [{
        property: "box-shadow", tokenName: null, declaredValue: "var(--tw-ring-shadow), var(--tw-shadow)",
        resolvedValue: "rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0.1) 0px 4px 6px -4px",
        confidence: "unknown", evidence: { selector: ".card", reason: "" },
      }],
    }));
    expect(rows(handle.host)).toBe(1);
  });
});
