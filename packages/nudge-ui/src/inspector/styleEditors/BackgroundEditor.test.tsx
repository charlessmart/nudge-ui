// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BackgroundEditor } from "./BackgroundEditor.tsx";
import { getChangeRecords, resetPendingRules } from "../tokens/editActions.ts";
import { makeSelected, mount, mockComputedStyle, restoreComputedStyle, setInputValue, setSelectValue, sheetText } from "./_testUtils.ts";
import type { MountHandle } from "./_testUtils.ts";

let handle: MountHandle;
beforeEach(() => { resetPendingRules(); document.body.innerHTML = ""; });
afterEach(() => { handle?.unmount(); restoreComputedStyle(); resetPendingRules(); document.body.innerHTML = ""; });

function button(label: string): HTMLButtonElement { return handle.host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!; }
function input(label: string): HTMLInputElement { return handle.host.querySelector<HTMLInputElement>(`[data-test="token-field"][aria-label="${label}"] input[data-test="raw-input"]`)!; }

describe("BackgroundEditor", () => {
  it("keeps an empty background section compact until its add button is opened", () => {
    const { selected } = makeSelected();
    mockComputedStyle({ "background-image": "none", "background-color": "rgba(0, 0, 0, 0)" });
    handle = mount(createElement(BackgroundEditor, { element: selected, tokenRow: {
      property: "background-color", authored: "transparent", declaredValue: "transparent",
      resolvedValue: "rgba(0, 0, 0, 0)", tokenName: null, confidence: "exact", evidence: { reason: "test" },
    } }));
    expect(button("Solid")).toBeNull();
    expect(handle.host.querySelector('[data-test="token-field"]')).toBeNull();
    act(() => button("Add background layer").click());
    expect(button("Solid")).not.toBeNull();
    expect(handle.host.querySelector('[data-property="background-color"] [data-test="token-field"]')).not.toBeNull();
    act(() => button("Remove background layer").click());
    expect(button("Solid")).toBeNull();
    expect(button("Add background layer")).not.toBeNull();
  });

  it("names the token behind a component's own variable", () => {
    const { selected } = makeSelected();
    mockComputedStyle({ "background-image": "none", "background-color": "rgb(119, 1, 45)" });
    handle = mount(createElement(BackgroundEditor, {
      element: selected,
      entries: [{ name: "--surface-critical", value: "#77012d", source: "theme.css:1" }],
      tokenRow: {
        property: "background-color", declaredValue: "var(--hash)", localValues: { "--hash": "var(--surface-critical)" },
        resolvedValue: "rgb(119, 1, 45)", tokenName: "--surface-critical", confidence: "exact", evidence: { reason: "test" },
      },
    }));
    expect(handle.host.querySelector('[data-test="token-chip"]')?.textContent).toContain("--surface-critical");
  });

  it("keeps the token while the page paints a hover color", () => {
    const { selected } = makeSelected();
    mockComputedStyle({ "background-image": "none", "background-color": "rgb(246, 82, 134)" });
    handle = mount(createElement(BackgroundEditor, {
      element: selected,
      entries: [{ name: "--surface-button", value: "#ff6b9a", source: "theme.css:1" }],
      tokenRow: {
        property: "background-color", declaredValue: "var(--surface-button)",
        resolvedValue: "rgb(246, 82, 134)", tokenName: "--surface-button", confidence: "probable", evidence: { reason: "test" },
      },
    }));
    expect(handle.host.querySelector('[data-test="token-chip"]')?.textContent).toContain("--surface-button");
  });

  it("returns to an empty section when the only background image is removed", () => {
    const { selected } = makeSelected();
    mockComputedStyle({ "background-image": "linear-gradient(red, blue)", "background-color": "transparent" });
    handle = mount(createElement(BackgroundEditor, { element: selected }));
    act(() => button("Remove background layer").click());
    expect(button("Gradient")).toBeNull();
    expect(input("Background image CSS")).toBeNull();
    expect(button("Add background layer")).not.toBeNull();
    expect(sheetText()).toContain("background-image: none");
  });

  it("inspects a computed gradient and records angle edits as background-image", () => {
    const { selected } = makeSelected();
    mockComputedStyle({ "background-image": "linear-gradient(35deg, rgb(255, 0, 0) 20%, rgba(0, 0, 255, 0.4) 85%)" });
    handle = mount(createElement(BackgroundEditor, { element: selected }));
    expect(button("Gradient").getAttribute("aria-pressed")).toBe("true");
    expect(input("Gradient angle").value).toBe("35deg");
    expect(input("Stop 2 position").value).toBe("85%");
    setInputValue(input("Gradient angle"), "125");
    expect(sheetText()).toContain("linear-gradient(125deg, rgb(255, 0, 0) 20%, rgba(0, 0, 255, 0.4) 85%)");
    expect(getChangeRecords().at(-1)?.property).toBe("background-image");
  });

  it("adds, moves, and removes stops while retaining at least two", () => {
    const { selected } = makeSelected();
    mockComputedStyle({ "background-image": "linear-gradient(90deg, red 0%, blue 100%)" });
    handle = mount(createElement(BackgroundEditor, { element: selected }));
    expect(button("Remove stop 1").disabled).toBe(true);
    act(() => button("Add gradient stop").click());
    setInputValue(input("Stop 3 position"), "72");
    expect(sheetText()).toContain("red 72%");
    act(() => button("Remove stop 3").click());
    expect(input("Stop 3 position")).toBeNull();
    expect(getChangeRecords()).toHaveLength(0);
    expect(input("Stop 1 position").value).toBe("0%");
    expect(input("Stop 2 position").value).toBe("100%");
  });

  it("changes gradient type and reverses colors", () => {
    const { selected } = makeSelected();
    mockComputedStyle({ "background-image": "linear-gradient(60deg, red 0%, blue 100%)" });
    handle = mount(createElement(BackgroundEditor, { element: selected }));
    const track = handle.host.querySelector('[data-test="gradient-track"]') as HTMLElement;
    expect(track.parentElement?.querySelector('button[aria-label="Reverse gradient"]')).toBeTruthy();
    const typeSelect = button("Gradient type");
    act(() => {
      typeSelect.focus();
      typeSelect.click();
    });
    expect(document.body.querySelector(".select__popup--fit")).toBeTruthy();
    const conic = document.body.querySelector<HTMLElement>('.select__item[data-value="conic"]')!;
    act(() => {
      conic.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      conic.click();
    });
    act(() => button("Reverse gradient").click());
    expect(sheetText()).toContain("conic-gradient(from 60deg, blue 0%, red 100%)");
  });

  it("changes a gradient to a solid layer without removing the base color", () => {
    const { selected } = makeSelected();
    mockComputedStyle({ "background-image": "linear-gradient(red, blue)", "background-color": "rgb(20, 40, 60)" });
    handle = mount(createElement(BackgroundEditor, { element: selected }));
    const top = handle.host.querySelector('[aria-label="Background layer 1"]')!;
    act(() => top.querySelector<HTMLButtonElement>('button[aria-label="Solid"]')!.click());
    expect(sheetText()).toContain("background-image: linear-gradient(#ffffff, #ffffff)");
    expect(getChangeRecords().some((record) => record.property === "background-color")).toBe(false);
    expect(input("Gradient angle")).toBeNull();
  });

  it("edits one gradient while preserving the image and base color beneath it", () => {
    const { selected } = makeSelected();
    mockComputedStyle({ "background-image": "linear-gradient(red, blue), url(example.png)", "background-color": "rgb(20, 40, 60)", "background-size": "auto, contain" });
    handle = mount(createElement(BackgroundEditor, { element: selected }));
    expect(handle.host.querySelectorAll('.background-editor__layer')).toHaveLength(3);
    setInputValue(input("Gradient angle"), "125");
    expect(sheetText()).toContain("linear-gradient(125deg, red 0%, blue 100%), url(example.png)");
    expect(getChangeRecords().some((record) => record.property === "background-color")).toBe(false);
    expect(handle.host.querySelector<HTMLImageElement>(".image-background__thumb")?.getAttribute("src")).toBe("example.png");
  });

  it("adds and removes a solid overlay without losing the underlying gradient", () => {
    const { selected } = makeSelected();
    mockComputedStyle({ "background-image": "linear-gradient(red, blue)", "background-color": "transparent" });
    handle = mount(createElement(BackgroundEditor, { element: selected }));
    act(() => button("Add background layer").click());
    setInputValue(input("Background Color"), "#00ff00");
    expect(sheetText()).toContain("background-image: linear-gradient(#00ff00, #00ff00), linear-gradient(red, blue)");
    act(() => button("Remove background layer").click());
    expect(input("Gradient angle")).not.toBeNull();
    expect(sheetText()).not.toContain("#00ff00");
    expect(getChangeRecords().filter((record) => record.property === "background-image")).toHaveLength(0);
  });

  it("sets the selected layer blend mode and preserves the other layer mode", () => {
    const { selected } = makeSelected();
    mockComputedStyle({ "background-image": "linear-gradient(red, blue), url(example.png)", "background-blend-mode": "normal, screen" });
    handle = mount(createElement(BackgroundEditor, { element: selected }));
    setSelectValue(button("Background blending mode"), "multiply");
    expect(sheetText()).toContain("background-blend-mode: multiply, screen");
    expect(getChangeRecords()).toHaveLength(1);
  });

  it("removes an image and its sizing and blend entries together", () => {
    const { selected } = makeSelected();
    mockComputedStyle({ "background-image": "url(first.png), url(second.png)", "background-size": "cover, contain", "background-blend-mode": "multiply, screen" });
    handle = mount(createElement(BackgroundEditor, { element: selected }));
    act(() => button("Remove background layer").click());
    expect(sheetText()).toContain("background-image: url(second.png)");
    expect(sheetText()).toContain("background-size: contain");
    expect(sheetText()).toContain("background-blend-mode: screen");
  });

  it("shows the base color token and preserves it when the gradient changes", () => {
    const { selected } = makeSelected();
    mockComputedStyle({ "background-image": "linear-gradient(red, blue)", "background-color": "rgb(0, 136, 204)" });
    handle = mount(createElement(BackgroundEditor, { element: selected,
      entries: [{ name: "--color-ocean", value: "#0088cc", source: "test.css:1" }],
      tokenRow: { property: "background-color", authored: "var(--color-ocean)", declaredValue: "var(--color-ocean)", resolvedValue: "rgb(0, 136, 204)",
        tokenName: "--color-ocean", confidence: "exact", evidence: { reason: "test" } },
    }));
    expect(handle.host.querySelector('[aria-label="Background Color"] [data-test="token-chip"]')?.textContent).toContain("--color-ocean");
    setInputValue(input("Gradient angle"), "125");
    expect(getChangeRecords().some((record) => record.property === "background-color")).toBe(false);
  });

  function pickToken(name: string): void {
    act(() => handle.host.querySelector<HTMLElement>('[aria-label="Background Color"] [data-test="token-chip"]')!.click());
    const option = Array.from(document.body.querySelectorAll<HTMLElement>('[data-test="suggestion-item"]')).find((item) => item.textContent?.includes(name));
    act(() => option!.click());
  }

  it("records the token that a new background token takes the place of", () => {
    const { selected } = makeSelected();
    mockComputedStyle({ "background-image": "none", "background-color": "rgb(0, 136, 204)" });
    handle = mount(createElement(BackgroundEditor, { element: selected,
      entries: [{ name: "--color-ocean", value: "#0088cc", source: "test.css:1" }, { name: "--color-sand", value: "#ddccaa", source: "test.css:2" }],
      tokenRow: { property: "background-color", authored: "var(--color-ocean)", declaredValue: "var(--color-ocean)", resolvedValue: "rgb(0, 136, 204)",
        tokenName: "--color-ocean", confidence: "exact", evidence: { reason: "test" } },
    }));
    pickToken("--color-sand");
    expect(getChangeRecords()).toMatchObject([{ property: "background-color", oldToken: { name: "--color-ocean" }, rawValue: "var(--color-sand)" }]);
  });

  it("writes the CSS of a token that is not a custom property", () => {
    const { selected } = makeSelected();
    mockComputedStyle({ "background-image": "none", "background-color": "rgb(0, 136, 204)" });
    handle = mount(createElement(BackgroundEditor, { element: selected,
      entries: [
        { name: "--color-ocean", value: "#0088cc", source: "test.css:1" },
        { name: "theme.colors.accent", value: "#abcdef", cssValue: "#abcdef", source: "tailwind.config.js:2" },
      ],
      tokenRow: { property: "background-color", authored: "var(--color-ocean)", declaredValue: "var(--color-ocean)", resolvedValue: "rgb(0, 136, 204)",
        tokenName: "--color-ocean", confidence: "exact", evidence: { reason: "test" } },
    }));
    pickToken("theme.colors.accent");
    expect(getChangeRecords()).toMatchObject([{ property: "background-color", rawValue: "#abcdef" }]);
  });

  it("shows the base color token authored through the background shorthand", () => {
    const { selected } = makeSelected();
    mockComputedStyle({ "background-image": "none", "background-color": "rgb(0, 136, 204)" });
    handle = mount(createElement(BackgroundEditor, { element: selected,
      entries: [{ name: "--color-ocean", value: "#0088cc", source: "test.css:1" }],
      tokenRow: { property: "background", authored: "var(--color-ocean)", declaredValue: "var(--color-ocean)", resolvedValue: "#0088cc",
        tokenName: "--color-ocean", confidence: "exact", evidence: { reason: "test" } },
    }));
    expect(handle.host.querySelector('[aria-label="Background Color"] [data-test="token-chip"]')?.textContent).toContain("--color-ocean");
  });

  it("shows the base color token when the browser computes it in color(srgb) syntax", () => {
    const { selected } = makeSelected();
    mockComputedStyle({ "background-image": "none", "background-color": "color(srgb 0 0.588235 1 / 0.06)" });
    handle = mount(createElement(BackgroundEditor, { element: selected,
      entries: [{ name: "--accent-surface-subtle", value: "color(srgb 0 0.588235 1 / 0.06)", source: "test.css:1" }],
      tokenRow: { property: "background-color", authored: "var(--accent-surface-subtle)", declaredValue: "var(--accent-surface-subtle)",
        resolvedValue: "color(srgb 0 0.588235 1 / 0.06)", tokenName: "--accent-surface-subtle", confidence: "exact", evidence: { reason: "test" } },
    }));
    expect(handle.host.querySelector('[aria-label="Background Color"] [data-test="token-chip"]')?.textContent).toContain("--accent-surface-subtle");
  });

  it("shows the token and opacity of a base color whose token is written in oklch", () => {
    const { selected } = makeSelected();
    const authored = "color-mix(in oklab, var(--color-red-500) 10%, transparent)";
    mockComputedStyle({ "background-image": "none", "background-color": "oklab(0.637 0.214213 0.1014 / 0.1)" });
    handle = mount(createElement(BackgroundEditor, { element: selected,
      entries: [{ name: "--color-red-500", value: "oklch(63.7% 0.237 25.331)", source: "test.css:1" }],
      tokenRow: { property: "background-color", authored, declaredValue: authored, resolvedValue: "oklab(0.637 0.214213 0.1014 / 0.1)",
        tokenName: "--color-red-500", confidence: "probable", evidence: { reason: "test" } },
    }));
    const field = handle.host.querySelector('[data-test="token-field"][aria-label="Background Color"]')!;
    expect(field.querySelector('[data-test="token-chip"]')?.textContent).toContain("--color-red-500");
    expect(field.querySelector<HTMLInputElement>('[data-test="color-opacity-input"]')?.value).toBe("10%");
  });

  it("shows a base color mixed from a token as its expression, not as the token", () => {
    const { selected } = makeSelected();
    const authored = "color-mix(in srgb, var(--color-ocean) 10%, white)";
    mockComputedStyle({ "background-image": "none", "background-color": "rgb(230, 243, 250)" });
    handle = mount(createElement(BackgroundEditor, { element: selected,
      entries: [{ name: "--color-ocean", value: "#0088cc", source: "test.css:1" }],
      tokenRow: { property: "background-color", authored, declaredValue: authored, resolvedValue: "#0088cc",
        tokenName: "--color-ocean", confidence: "exact", evidence: { reason: "test" } },
    }));
    const field = handle.host.querySelector('[data-test="token-field"][aria-label="Background Color"]')!;
    expect(field.querySelector('[data-test="token-chip"]')).toBeNull();
    expect(field.querySelector<HTMLInputElement>('[data-test="raw-input"]')?.value).toBe(authored);
  });

  it("blocks edits when an inline background shorthand owns the cascade", () => {
    const { selected, el } = makeSelected();
    el.style.background = "red";
    mockComputedStyle({ "background-image": "linear-gradient(red, blue)" });
    handle = mount(createElement(BackgroundEditor, { element: selected }));
    expect(button("Solid").disabled).toBe(true);
    expect(button("Add gradient stop").disabled).toBe(true);
    expect(input("Gradient angle").disabled).toBe(true);
    expect(getChangeRecords()).toHaveLength(0);
  });

  it("reads a newly selected element instead of carrying the previous gradient draft", () => {
    const first = makeSelected("First", "src/First.tsx:1:1");
    mockComputedStyle({ "background-image": "linear-gradient(red, blue)" });
    handle = mount(createElement(BackgroundEditor, { element: first.selected }));
    setInputValue(input("Gradient angle"), "25");
    const second = makeSelected("Second", "src/Second.tsx:1:1");
    mockComputedStyle({ "background-image": "url(other.png)" });
    act(() => handle.root.render(createElement(BackgroundEditor, { element: second.selected })));
    expect(button("Image").getAttribute("aria-pressed")).toBe("true");
    expect(handle.host.querySelector<HTMLImageElement>(".image-background__thumb")?.getAttribute("src")).toBe("other.png");
  });

  it("selects a stop color token and unlinks it without losing opacity", () => {
    const { selected } = makeSelected();
    mockComputedStyle({ "background-image": "linear-gradient(90deg, rgba(255, 0, 0, 0.4) 0%, blue 100%)" });
    handle = mount(createElement(BackgroundEditor, {
      element: selected,
      entries: [{ name: "--color-ocean", value: "#0088cc", source: "test.css:1" }],
    }));
    setInputValue(input("Stop 1 color"), "var(--color-ocean)");
    expect(sheetText()).toContain("color-mix(in srgb, var(--color-ocean) 40%, transparent) 0%");
    const colorField = handle.host.querySelector('[data-test="token-field"][aria-label="Stop 1 color"]')!;
    expect(colorField.querySelector('[data-test="token-chip"]')?.textContent).toContain("--color-ocean");
    act(() => colorField.querySelector<HTMLButtonElement>('[data-test="delink-btn"]')!.click());
    expect(sheetText()).toContain("rgb(0 136 204 / 40%) 0%");
    expect(colorField.querySelector('[data-test="token-chip"]')).toBeNull();
  });

});
