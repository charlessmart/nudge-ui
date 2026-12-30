// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { mountInspector, unmountInspector } from "../index.ts";
import { appendChange, clearActiveDraft } from "../drafts/store.ts";
import { acquireLease, releaseLease } from "../canvas/workspaceLease.ts";
import { isOriginalPreviewActive, setOriginalPreviewActive } from "./originalPreview.ts";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeRecord(property: string, rawValue: string) {
  return {
    cid: "Button",
    file: "src/Button.tsx",
    line: 1,
    selector: '[data-cid="Button"]',
    property,
    oldToken: null,
    newToken: null,
    rawValue,
    source: { file: "src/Button.tsx", line: 1, component: "Button" },
  };
}

function sheetText(): string {
  return document.getElementById("nudge-ui-styles")?.textContent ?? "";
}

describe("original preview", () => {
  let host: HTMLDivElement;

  beforeEach(() => {
    host = document.createElement("div");
    host.id = "nudge-ui-root";
    document.body.appendChild(host);
    acquireLease();
  });

  afterEach(() => {
    act(() => {
      unmountInspector();
    });
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "\\", code: "Backslash", bubbles: true }));
    setOriginalPreviewActive(false);
    clearActiveDraft();
    releaseLease();
    host.remove();
    document.getElementById("nudge-ui-styles")?.remove();
  });

  it("holding backslash suspends the preview and releasing restores it", () => {
    act(() => {
      expect(appendChange(makeRecord("color", "red"))).toBe("applied");
      mountInspector(host);
    });
    expect(sheetText()).toContain("red");

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "\\", code: "Backslash", bubbles: true, cancelable: true }));
    });
    expect(isOriginalPreviewActive()).toBe(true);
    expect(sheetText()).toBe("");

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "\\", code: "Backslash", bubbles: true, cancelable: true }));
    });
    expect(isOriginalPreviewActive()).toBe(false);
    expect(sheetText()).toContain("red");
  });

  it("ignores backslash typed into editable elements", () => {
    act(() => {
      expect(appendChange(makeRecord("color", "red"))).toBe("applied");
      mountInspector(host);
    });
    const input = document.createElement("input");
    document.body.appendChild(input);
    try {
      act(() => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "\\", code: "Backslash", bubbles: true, cancelable: true }));
      });
      expect(isOriginalPreviewActive()).toBe(false);
      expect(sheetText()).toContain("red");
    } finally {
      input.remove();
    }
  });

  it("restores the preview when the window loses focus with backslash held", () => {
    act(() => {
      expect(appendChange(makeRecord("color", "red"))).toBe("applied");
      mountInspector(host);
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "\\", code: "Backslash", bubbles: true, cancelable: true }));
    });
    expect(isOriginalPreviewActive()).toBe(true);

    act(() => { window.dispatchEvent(new Event("blur")); });
    expect(isOriginalPreviewActive()).toBe(false);
    expect(sheetText()).toContain("red");
  });

  it("shift+backslash toggles the panel without starting the preview", () => {
    act(() => {
      expect(appendChange(makeRecord("color", "red"))).toBe("applied");
      mountInspector(host);
    });
    const panel = host.shadowRoot!.querySelector(".panel")!;
    const before = panel.getAttribute("data-open");

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "|", code: "Backslash", shiftKey: true, bubbles: true, cancelable: true }));
    });
    expect(isOriginalPreviewActive()).toBe(false);
    expect(sheetText()).toContain("red");
    expect(panel.getAttribute("data-open")).not.toBe(before);
  });
});
