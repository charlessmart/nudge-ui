// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { mountInspector, unmountInspector } from "../index.ts";
import { getSelectedElement, setSelectedElement, setSelectedElements } from "../selection/selectionStore.ts";
import { setInspectorTab } from "./inspectorTabStore.ts";
import * as selectionResolver from "../selection/resolveSelection.ts";
import { resolveSelectionFromElement } from "../selection/resolveSelection.ts";
import { appendChange, clearActiveDraft, getChangesList } from "../drafts/store.ts";
import { acquireLease, releaseLease } from "../canvas/workspaceLease.ts";
import { addCanvasCard, getCanvasCards, removeCanvasCard } from "../canvas/canvasStore.ts";
import { clearRestoreCount } from "../canvas/sessionStore.ts";
import { configureNudgeUiRuntime, getNudgeUiRuntimeConfig } from "../runtime/runtimeConfig.ts";
import { setInputValue } from "../styleEditors/_testUtils.ts";
import { clearComments, getComments, saveComment } from "../comments/store.ts";
import { beginInlineTextEdit } from "../inline-text/inlineTextEditor.ts";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function pressKey(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  window.dispatchEvent(event);
  return event;
}

describe("InspectorShell", () => {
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
    setInspectorTab("styles");
    clearActiveDraft();
    clearComments();
    clearRestoreCount();
    releaseLease();
    host.remove();
  });

  it.each([
    { tag: "video", text: "Video fallback", visible: false },
    { tag: "p", text: "Inherited typography is still useful here", visible: true },
  ])("shows Text and Color only when relevant to a selected $tag", ({ tag, text, visible }) => {
    const parent = document.createElement("div");
    parent.style.fontFamily = "serif";
    parent.style.color = "rgb(30, 60, 90)";
    const selected = document.createElement(tag);
    selected.dataset.cid = "Content";
    selected.dataset.src = "fixtures/content.tsx:1:1";
    selected.style.color = "red";
    selected.textContent = text;
    parent.append(selected);
    document.body.append(parent);
    try {
      act(() => {
        setSelectedElement(resolveSelectionFromElement(selected));
        mountInspector(host);
      });
      expect(Boolean(host.shadowRoot?.querySelector('[data-test="typography"]'))).toBe(visible);
      expect(Boolean(host.shadowRoot?.querySelector('[data-test="color-picker"][data-property="color"]'))).toBe(visible);
      expect(host.shadowRoot?.querySelector('[data-test="background-editor"]')).not.toBeNull();
    } finally {
      act(() => setSelectedElement(null));
      parent.remove();
    }
  });
  it("removes the source-site scope section for a uniquely mounted element", () => {
    const selected = document.createElement("button");
    selected.id = "save";
    selected.className = "primary";
    selected.dataset.cid = "Selected";
    selected.dataset.src = "fixtures/selected.tsx:1:1";
    document.body.appendChild(selected);

    try {
      act(() => {
        setSelectedElement(resolveSelectionFromElement(selected));
        mountInspector(host);
      });

      expect(host.shadowRoot?.querySelector('[data-test="edit-scope"]')).toBeNull();
      expect(host.shadowRoot?.querySelector('[data-test="selection-name"] .editor__title')?.textContent).toBe("Button");
      expect(host.shadowRoot?.querySelector('[data-test="selection-detail"]')?.textContent).toBe("button#save.primary");
      expect(host.shadowRoot?.querySelector('[data-test="selection-linked-icon"]')).toBeNull();
    } finally {
      setSelectedElement(null);
      selected.remove();
    }
  });

  it("does not re-resolve component metadata after a CSS edit", () => {
    const selected = document.createElement("button");
    selected.textContent = "Save";
    selected.dataset.cid = "Selected";
    selected.dataset.src = "fixtures/selected.tsx:1:1";
    document.body.appendChild(selected);
    const resolveSpy = vi.spyOn(selectionResolver, "resolveSelectionFromElement");

    try {
      act(() => {
        setSelectedElement(selectionResolver.resolveSelectionFromElement(selected));
        mountInspector(host);
      });
      resolveSpy.mockClear();

      const input = host.shadowRoot?.querySelector<HTMLInputElement>(
        '[data-test="token-field"][data-property="font-size"] [data-test="raw-input"]',
      );
      expect(input).not.toBeNull();

      setInputValue(input!, "18px");

      expect(resolveSpy).not.toHaveBeenCalled();
    } finally {
      resolveSpy.mockRestore();
      setSelectedElement(null);
      selected.remove();
    }
  });

  it("shows the source-site scope status when multiple elements share a source site", () => {
    const selected = document.createElement("button");
    selected.dataset.cid = "Selected";
    selected.dataset.src = "fixtures/selected.tsx:1:1";
    const linked = document.createElement("button");
    linked.dataset.cid = "Selected";
    linked.dataset.src = "fixtures/selected.tsx:1:1";
    document.body.append(selected, linked);

    try {
      act(() => {
        setSelectedElement(resolveSelectionFromElement(selected));
        mountInspector(host);
      });

      const scope = host.shadowRoot?.querySelector('[data-test="edit-scope"]');
      expect(scope).not.toBeNull();
      expect(scope?.textContent).toContain("Linked (2)");
      expect(host.shadowRoot?.querySelector('[data-test="selection-linked-icon"]')).not.toBeNull();
      expect(host.shadowRoot?.querySelector('[data-test="selection"]')?.className)
        .not.toContain("selection--without-scope-callout");
    } finally {
      setSelectedElement(null);
      selected.remove();
      linked.remove();
    }
  });

  it("exposes shared style controls for multi-selection without a count label", () => {
    const first = document.createElement("button");
    first.textContent = "First";
    first.dataset.cid = "Heading";
    first.dataset.src = "fixtures/heading.tsx:1:1";
    const second = document.createElement("button");
    second.textContent = "Second";
    second.dataset.cid = "Heading";
    second.dataset.src = "fixtures/heading.tsx:1:1";
    document.body.append(first, second);

    try {
      act(() => {
        setSelectedElements([
          resolveSelectionFromElement(first)!,
          resolveSelectionFromElement(second)!,
        ]);
        mountInspector(host);
      });

      const shadow = host.shadowRoot!;
      expect(shadow.querySelector('[data-test="multi-selection-summary"]')).toBeNull();
      expect(shadow.querySelector('[data-test="component-props-section"]')).toBeNull();
      expect(shadow.querySelector('[data-test="layout-section"]')).not.toBeNull();
      expect(shadow.querySelector('[data-test="layout-size"]')).not.toBeNull();
      expect(shadow.querySelector('[data-test="appearance-section"]')).not.toBeNull();
      expect(shadow.querySelector('[data-test="typography"]')).not.toBeNull();
      expect(shadow.querySelector('[data-test="border-editor"]')).not.toBeNull();
      expect(shadow.querySelector('[data-test="box-shadow-editor"]')).not.toBeNull();
    } finally {
      setSelectedElement(null);
      first.remove();
      second.remove();
    }
  });

  it("disables partial group editing when repeated outputs are indistinguishable", () => {
    const elements = Array.from({ length: 3 }, () => {
      const element = document.createElement("button");
      element.dataset.cid = "Heading";
      element.dataset.src = "fixtures/heading.tsx:1:1";
      document.body.appendChild(element);
      return element;
    });

    try {
      act(() => {
        setSelectedElements(elements.slice(0, 2).map((element) => resolveSelectionFromElement(element)!));
        mountInspector(host);
      });

      const shadow = host.shadowRoot!;
      expect(shadow.querySelector('[data-test="multi-selection-summary"]')).toBeNull();
      expect(shadow.querySelector('[data-test="multi-selection-uneditable"]')).not.toBeNull();
      expect(shadow.querySelector('[data-test="style-editors"]')).toBeNull();
    } finally {
      setSelectedElement(null);
      elements.forEach((element) => element.remove());
    }
  });

  it("clears changes from the prompt row without removing canvas frames", () => {
    const card = addCanvasCard(window.location.href);
    act(() => {
      appendChange({
        cid: "Button",
        file: "src/Button.tsx",
        line: 1,
        selector: '[data-cid="Button"]',
        property: "color",
        oldToken: null,
        newToken: null,
        rawValue: "red",
        source: { file: "src/Button.tsx", line: 1, component: "Button" },
      });
      mountInspector(host);
    });
    const shadow = host.shadowRoot!;
    const clear = shadow.querySelector<HTMLButtonElement>('[data-test="clear-session"]')!;
    expect(clear.getAttribute("aria-label")).toBe("Clear changes");
    expect(clear.closest(".copy-prompt__changes")?.querySelector('[data-test="changes-toggle"]')?.textContent).toBe("1 change");

    act(() => {
      (shadow.querySelector('[data-test="clear-session"]') as HTMLButtonElement).click();
    });
    expect(host.shadowRoot?.querySelector('[data-test="changes-log"]')).toBeNull();
    expect(host.shadowRoot?.querySelector<HTMLButtonElement>('[data-test="clear-session"]')?.disabled).toBe(true);
    expect(getCanvasCards().find((candidate) => candidate.id === card.id)).toEqual(card);
    removeCanvasCard(card.id);
  });

  it("ends the panel header with settings and then closing Nudge", () => {
    act(() => { mountInspector(host); });
    const actions = [...host.shadowRoot!.querySelectorAll(".panel__header-actions button")];
    expect(actions.map((button) => button.getAttribute("aria-label"))).toEqual(["Settings", "Close Nudge"]);
  });

  it("lists the keyboard shortcuts in the settings", () => {
    act(() => { mountInspector(host); });
    const shadow = host.shadowRoot!;
    act(() => { shadow.querySelector<HTMLButtonElement>('[data-test="settings-button"]')!.click(); });
    expect(shadow.querySelector('[data-test="settings-shortcuts"]')).toBeNull();
    act(() => { shadow.querySelector<HTMLButtonElement>('[data-test="settings-nav-shortcuts"]')!.click(); });
    expect(shadow.querySelector('[data-test="prompt-settings-dialog"]')).toBeNull();
    const rows = [...shadow.querySelectorAll('[data-test="settings-shortcuts"] .settings__shortcut')].map((row) => row.textContent);
    expect(rows).toContain("Use app normallyHoldA");
    expect(rows).toContain("InspectionD");
  });

  it("resets canvas frames from the bottom of the settings menu", () => {
    addCanvasCard(window.location.href);
    act(() => { mountInspector(host); });
    const cards = getCanvasCards();
    const cardCount = cards.length;
    const shadow = host.shadowRoot!;
    act(() => { shadow.querySelector<HTMLButtonElement>('[data-test="settings-button"]')!.click(); });
    const button = shadow.querySelector<HTMLButtonElement>('[data-test="settings-reset-canvas"]')!;
    expect(button.textContent).toBe("Reset canvas");
    expect(button.parentElement?.lastElementChild).toBe(button);
    act(() => { button.click(); });
    expect(getCanvasCards()).toHaveLength(cardCount);
    act(() => { shadow.querySelector<HTMLButtonElement>('[data-test="settings-reset-cancel"]')!.click(); });
    expect(shadow.querySelector('[data-test="settings-reset-confirm"]')).toBeNull();
    expect(getCanvasCards()).toHaveLength(cardCount);
    act(() => { button.click(); });
    act(() => { shadow.querySelector<HTMLButtonElement>('[data-test="settings-reset-confirm-button"]')!.click(); });
    expect(getCanvasCards().filter((card) => cards.some((old) => old.id === card.id))).toEqual([]);
  });

  it("clears persisted comments when comments are the only pending changes", () => {
    saveComment({
      id: "heading-comment", route: window.location.href, tag: "h1", note: "Make this welcoming",
      target: { sourceSite: { cid: "Heading", src: "src/App.tsx:10:3" },
        locator: { kind: "evidence", occurrence: 0, props: null, text: "Heading" } },
      baseline: "original", viewport: "800:600", handedOff: false,
    });
    act(() => mountInspector(host));
    expect(host.shadowRoot?.querySelector('[data-test="changes-log"]')).toBeNull();
    const clear = host.shadowRoot?.querySelector<HTMLButtonElement>('[data-test="clear-session"]');
    expect(clear).not.toBeNull();
    act(() => clear!.click());

    expect(getComments()).toEqual([]);
    const key = Object.keys(localStorage).find((key) => key.endsWith(":comments:v1"))!;
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual([]);
    expect(host.shadowRoot?.querySelector<HTMLButtonElement>('[data-test="clear-session"]')?.disabled).toBe(true);
  });

  it("announces an unsupported inline-text attempt and clears it after success", () => {
    const unsupported = document.createElement("div");
    unsupported.dataset.cid = "EmptyCopy";
    unsupported.dataset.src = "fixtures/empty-copy.tsx:8:3";
    document.body.append(unsupported);

    expect(beginInlineTextEdit(unsupported)).toMatchObject({
      kind: "rejected",
      reason: "no-text",
    });

    act(() => {
      mountInspector(host);
    });

    const shadow = host.shadowRoot!;
    const diagnostic = shadow.querySelector<HTMLElement>('[data-test="inline-text-diagnostic"]');
    expect(diagnostic?.getAttribute("role")).toBe("status");
    expect(diagnostic?.getAttribute("aria-live")).toBe("polite");
    expect(diagnostic?.getAttribute("aria-atomic")).toBe("true");
    expect(diagnostic?.className).toContain("status-callout--danger");
    expect(diagnostic?.querySelector("strong")).toBeNull();
    expect(diagnostic?.textContent).toBe("Can't edit: no text here. Double-click the words instead.");

    const editable = document.createElement("p");
    editable.dataset.cid = "EditableCopy";
    editable.dataset.src = "fixtures/editable-copy.tsx:12:3";
    editable.textContent = "Editable copy";
    document.body.append(editable);
    const session = beginInlineTextEdit(editable);
    if ("kind" in session) throw new Error(session.message);
    act(() => {
      session.commit();
    });

    expect(shadow.querySelector('[data-test="inline-text-diagnostic"]')).toBeNull();
  });

  it("keeps the iframe workspace active without a page-mode switch", () => {
    act(() => {
      mountInspector(host);
    });
    const shadow = host.shadowRoot!;

    expect(shadow.querySelector('[data-test="mode-canvas"]')).toBeNull();
    expect(shadow.querySelector('[data-test^="presentation-"]')).toBeNull();
    expect(shadow.querySelector('[data-test="canvas-workspace"]')).not.toBeNull();
    expect(shadow.querySelector('[data-test="canvas-toolbar"]')).not.toBeNull();
    expect(shadow.querySelector('[data-test="copy-prompt-control"]')).not.toBeNull();
    expect(shadow.querySelector('[data-test="settings-button"]')).not.toBeNull();
    expect(shadow.querySelector('[data-test="copy-prompt-menu"]')).toBeNull();

    act(() => {
      pressKey({ key: "\\", code: "Backslash", metaKey: true });
    });
    expect(shadow.querySelector('[data-test="show-inspector"]')).not.toBeNull();
    expect(shadow.querySelector('[data-test="canvas-toolbar"]')).not.toBeNull();
  });



  it("Alt+I toggles the panel's data-open attribute", () => {
    act(() => {
      mountInspector(host);
    });
    const shadow = host.shadowRoot!;
    const panel = shadow.querySelector(".panel")!;
    const before = panel.getAttribute("data-open");

    act(() => {
      pressKey({ key: "i", code: "KeyI", altKey: true });
    });
    const first = panel.getAttribute("data-open");
    expect(first).not.toBe(before);

    act(() => {
      pressKey({ key: "i", code: "KeyI", altKey: true });
    });
    const second = panel.getAttribute("data-open");
    expect(second).toBe(before);
  });

  it("prevents page-scrolling Space and arrow keys while open", () => {
    act(() => {
      mountInspector(host);
    });

    let space: KeyboardEvent;
    let arrowDown: KeyboardEvent;
    act(() => {
      space = pressKey({ code: "Space", key: " " });
      arrowDown = pressKey({ key: "ArrowDown" });
    });
    expect(space!.defaultPrevented).toBe(true);
    expect(arrowDown!.defaultPrevented).toBe(true);
  });

  it("leaves arrow keys available to focused inspector inputs", () => {
    act(() => {
      mountInspector(host);
    });
    const shadow = host.shadowRoot!;
    act(() => {
      (shadow.querySelector('[data-test="panel-view-tokens"]') as HTMLButtonElement).click();
    });
    const input = shadow.querySelector('[data-test="token-search"]') as HTMLInputElement;

    const event = new KeyboardEvent("keydown", {
      key: "ArrowLeft",
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    act(() => {
      input.focus();
      input.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(false);
  });

  it("keeps the panel view when an element is selected", () => {
    const target = document.createElement("button");
    target.dataset.cid = "Selected";
    target.dataset.src = "fixtures/selected.tsx:1:1";
    document.body.append(target);

    try {
      act(() => {
        mountInspector(host);
      });
      const shadow = host.shadowRoot!;
      act(() => {
        shadow.querySelector<HTMLButtonElement>('[data-test="panel-view-tokens"]')!.click();
      });
      expect(shadow.querySelector('[data-test="document-tokens"]')).not.toBeNull();

      act(() => {
        setSelectedElement(resolveSelectionFromElement(target));
      });
      expect(shadow.querySelector('[data-test="document-tokens"]')).not.toBeNull();
    } finally {
      act(() => setInspectorTab("styles"));
      act(() => setSelectedElement(null));
      target.remove();
    }
  });

  it("does not delete the selected element from a focused inspector input", () => {
    act(() => {
      mountInspector(host);
    });
    const selected = document.createElement("div");
    selected.setAttribute("data-cid", "Selected");
    selected.setAttribute("data-src", "src/Selected.tsx:1:1");
    document.body.append(selected);
    act(() => {
      setSelectedElement(resolveSelectionFromElement(selected));
    });
    act(() => {
      host.shadowRoot!.querySelector<HTMLButtonElement>('[data-test="panel-view-tokens"]')!.click();
    });
    const input = host.shadowRoot!.querySelector('[data-test="token-search"]') as HTMLInputElement;
    const event = new KeyboardEvent("keydown", {
      key: "Delete",
      bubbles: true,
      composed: true,
      cancelable: true,
    });

    act(() => {
      input.focus();
      input.dispatchEvent(event);
    });

    expect(selected.isConnected).toBe(true);
    expect(event.defaultPrevented).toBe(false);
    act(() => {
      setSelectedElement(null);
      selected.remove();
    });
  });

  it("clears the selected element on Escape", () => {
    const selected = document.createElement("div");
    selected.setAttribute("data-cid", "Selected");
    selected.setAttribute("data-src", "src/Selected.tsx:1:1");
    document.body.append(selected);

    try {
      act(() => {
        setSelectedElement(resolveSelectionFromElement(selected));
        mountInspector(host);
      });
      expect(getSelectedElement()?.domElement).toBe(selected);

      let event: KeyboardEvent;
      act(() => {
        event = pressKey({ key: "Escape" });
      });

      expect(getSelectedElement()).toBeNull();
      expect(host.shadowRoot?.querySelector('[data-test="empty-state"]')).not.toBeNull();
      expect(event!.defaultPrevented).toBe(true);
    } finally {
      setSelectedElement(null);
      selected.remove();
    }
  });

  it("collapses from the header and restores through the floating icon button", () => {
    act(() => {
      mountInspector(host);
    });
    const shadow = host.shadowRoot!;
    const panel = shadow.querySelector(".panel")!;
    const collapse = shadow.querySelector('[data-test="collapse-inspector"]') as HTMLButtonElement;
    expect(collapse.getAttribute("aria-label")).toBe("Collapse inspector");

    act(() => collapse.click());
    expect(panel.getAttribute("data-open")).toBe("false");

    const show = shadow.querySelector('[data-test="show-inspector"]') as HTMLButtonElement;
    expect(show.getAttribute("aria-label")).toBe("Show inspector");
    act(() => show.click());
    expect(panel.getAttribute("data-open")).toBe("true");
  });

  it("non-Alt+I keys do not toggle", () => {
    act(() => {
      mountInspector(host);
    });
    const shadow = host.shadowRoot!;
    const panel = shadow.querySelector(".panel")!;
    const before = panel.getAttribute("data-open");

    act(() => {
      pressKey({ key: "i", code: "KeyI" });
      pressKey({ key: "a", code: "KeyA", altKey: true });
      pressKey({ key: "I", code: "KeyI" });
    });
    expect(panel.getAttribute("data-open")).toBe(before);
  });

  it("Backslash visibility shortcuts toggle the panel but leave editable fields alone", () => {
    act(() => {
      mountInspector(host);
    });
    const shadow = host.shadowRoot!;
    const panel = shadow.querySelector(".panel")!;
    const before = panel.getAttribute("data-open");

    act(() => {
      pressKey({ key: "|", code: "Backslash", shiftKey: true });
    });
    expect(panel.getAttribute("data-open")).not.toBe(before);

    act(() => {
      pressKey({ key: "\\", code: "Backslash", metaKey: true });
    });
    expect(panel.getAttribute("data-open")).toBe(before);

    act(() => {
      pressKey({ key: "\\", code: "Backslash", ctrlKey: true });
    });
    expect(panel.getAttribute("data-open")).not.toBe(before);

    act(() => {
      shadow.querySelector<HTMLButtonElement>('[data-test="panel-view-tokens"]')!.click();
    });
    const input = shadow.querySelector('[data-test="token-search"]') as HTMLInputElement;
    act(() => {
      input.focus();
      input.dispatchEvent(new KeyboardEvent("keydown", {
        key: "\\",
        code: "Backslash",
        ctrlKey: true,
        bubbles: true,
        composed: true,
        cancelable: true,
      }));
    });
    expect(panel.getAttribute("data-open")).not.toBe(before);
  });

  it("mountInspector is idempotent across remounts", () => {
    act(() => {
      mountInspector(host);
    });
    expect(host.shadowRoot).not.toBeNull();
    act(() => {
      unmountInspector();
    });
    const host2 = document.createElement("div");
    document.body.appendChild(host2);
    act(() => {
      mountInspector(host2);
    });
    expect(host2.shadowRoot).not.toBeNull();
    expect(host2.shadowRoot!.textContent).not.toContain("Inspector shell ready");
    host2.remove();
  });

  it("preserves workspace changes across mounted inspector lifetimes", () => {
    expect(appendChange({
      cid: "Button",
      file: "src/Button.tsx",
      line: 1,
      selector: '[data-cid="Button"]',
      property: "color",
      oldToken: null,
      newToken: null,
      rawValue: "red",
      source: { file: "src/Button.tsx", line: 1, component: "Button" },
    })).toBe("applied");
    expect(getChangesList()).toHaveLength(1);

    act(() => {
      mountInspector(host);
      expect(getChangesList()).toHaveLength(1);
      unmountInspector();
    });

    expect(getChangesList()).toHaveLength(1);

    act(() => {
      mountInspector(host);
    });
    expect(getChangesList()).toHaveLength(1);
  });
});
