// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installPageHold, type PageHold } from "./pageHold.ts";

let hold: PageHold;
let heard: string[];
let removeListeners: () => void;

const HEARD = ["blur", "focus", "focusin", "focusout", "mouseout", "mouseover", "mouseleave", "mouseenter", "pointerdown", "click"] as const;

function byId(id: string): HTMLElement {
  return document.getElementById(id)!;
}

/** What the app hears, with the element each event is about. */
function listenAsApp(): () => void {
  const listener = (event: Event): void => {
    if (event.target instanceof Element && event.target.id) heard.push(`${event.type} ${event.target.id}`);
  };
  for (const type of HEARD) document.addEventListener(type, listener, true);
  return () => {
    for (const type of HEARD) document.removeEventListener(type, listener, true);
  };
}

function movePointer(from: string | null, to: string | null): void {
  const left = from ? byId(from) : null;
  const entered = to ? byId(to) : null;
  left?.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, composed: true, relatedTarget: entered }));
  if (left && !left.contains(entered)) left.dispatchEvent(new MouseEvent("mouseleave", { relatedTarget: entered }));
  entered?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, composed: true, relatedTarget: left }));
  if (entered && !entered.contains(left)) entered.dispatchEvent(new MouseEvent("mouseenter", { relatedTarget: left }));
}

function press(target: Element): void {
  target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, composed: true }));
}

function install(panel: HTMLElement | null): void {
  hold = installPageHold({ panel, trusts: () => true });
  removeListeners = listenAsApp();
}

beforeEach(() => {
  heard = [];
  document.body.innerHTML = `
    <input id="name"><input id="email">
    <div id="card"><span id="item"></span></div>
    <p id="text"></p>
    <div id="nudge-ui-root"></div>`;
});

afterEach(() => {
  removeListeners();
  hold.dispose();
  vi.restoreAllMocks();
});

describe("a page hold in a frame", () => {
  const ownParent = Object.getOwnPropertyDescriptor(window, "parent")!;
  let editor: EventTarget;
  let editorHasFocus: boolean;

  beforeEach(() => {
    editorHasFocus = true;
    editor = Object.assign(new EventTarget(), { document: { hasFocus: () => editorHasFocus } });
    Object.defineProperty(window, "parent", { configurable: true, value: editor });
    install(null);
  });

  afterEach(() => {
    hold.dispose();
    Object.defineProperty(window, "parent", ownParent);
  });

  it("keeps nothing from the app while Nudge is closed or the app is in use", () => {
    for (const mode of ["off", "app"] as const) {
      hold.setMode(mode);
      byId("name").focus();
      heard = [];
      byId("email").focus();
      movePointer("item", "text");
      expect(heard).toEqual([
        "blur name", "focusout name", "focus email", "focusin email",
        "mouseout item", "mouseleave item", "mouseover text", "mouseenter text",
      ]);
    }
  });

  it("does not tell the app that focus or pointer left while a tool is active", () => {
    hold.setMode("app");
    byId("name").focus();
    movePointer(null, "item");
    hold.setMode("tool");
    heard = [];
    byId("name").blur();
    byId("email").focus();
    movePointer("item", "text");
    movePointer("text", null);
    expect(heard).toEqual([]);
  });

  it("holds a blur that goes to Nudge's page, not one that goes to another window", () => {
    hold.setMode("app");
    byId("name").focus();
    heard = [];
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    byId("name").blur();
    window.dispatchEvent(new FocusEvent("blur"));
    expect(heard).toEqual([]);

    editorHasFocus = false;
    byId("name").focus();
    byId("name").blur();
    expect(heard).toEqual(["blur name", "focusout name"]);
  });

  it("holds the blur of a press in the editor, which comes while the frame still has the focus", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    hold.setMode("app");
    byId("name").focus();
    heard = [];
    editor.dispatchEvent(new Event("pointerdown"));
    byId("name").blur();
    expect(heard).toEqual([]);

    press(byId("text"));
    expect(document.activeElement).toBe(byId("name"));
    byId("name").blur();
    expect(heard).toEqual(["pointerdown text", "blur name", "focusout name"]);
  });

  it("puts the focus back without a word, and lets the real blur through afterwards", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    hold.setMode("app");
    byId("name").focus();
    hold.setMode("tool");
    byId("email").focus();
    heard = [];
    hold.setMode("app");
    expect(document.activeElement).toBe(byId("name"));
    expect(heard).toEqual([]);
    byId("name").blur();
    expect(heard).toEqual(["blur name", "focusout name"]);
  });

  it("waits for a press in the app when the focus is still with Nudge", () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    hold.setMode("app");
    byId("name").focus();
    hold.setMode("tool");
    byId("name").blur();
    heard = [];
    hold.setMode("app");
    expect(document.activeElement).toBe(document.body);
    hasFocus.mockReturnValue(true);
    press(byId("text"));
    expect(document.activeElement).toBe(byId("name"));
    expect(heard).toEqual(["pointerdown text"]);
  });

  it("tells the late blur itself when the element cannot take the focus back", () => {
    hold.setMode("app");
    byId("name").focus();
    hold.setMode("tool");
    byId("name").blur();
    (byId("name") as HTMLInputElement).disabled = true;
    heard = [];
    hold.setMode("off");
    expect(heard).toEqual(["blur name", "focusout name"]);
  });

  it("tells the late blur when the focus comes back to another element", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    hold.setMode("app");
    byId("name").focus();
    hold.setMode("tool");
    byId("name").blur();
    hold.setMode("app");
    heard = [];
    byId("email").focus();
    expect(heard).toEqual(["blur name", "focusout name", "focus email", "focusin email"]);
  });

  it("moves the pointer from where the app last knew it to where it comes back", () => {
    hold.setMode("app");
    movePointer(null, "item");
    movePointer("item", null);
    hold.setMode("tool");
    movePointer(null, "email");
    movePointer("email", null);
    hold.setMode("app");
    heard = [];
    movePointer(null, "text");
    expect(heard).toEqual([
      "mouseout item", "mouseleave item", "mouseleave card", "mouseover text", "mouseenter text",
    ]);
    heard = [];
    movePointer("text", "item");
    expect(heard).toEqual(["mouseout text", "mouseleave text", "mouseover item", "mouseenter item"]);
  });

  it("says nothing when the pointer comes back to the same element", () => {
    hold.setMode("app");
    movePointer(null, "item");
    movePointer("item", null);
    heard = [];
    movePointer(null, "item");
    expect(heard).toEqual([]);
    movePointer("item", "text");
    expect(heard[0]).toBe("mouseout item");
  });

  it("holds nothing after it is disposed, and tells what it held", () => {
    hold.setMode("tool");
    movePointer("item", "text");
    expect(heard).toEqual([]);
    hold.dispose();
    expect(heard).toEqual(["mouseout item", "mouseleave item", "mouseleave card"]);
    heard = [];
    byId("name").focus();
    byId("name").blur();
    expect(heard).toEqual(["focus name", "focusin name", "blur name", "focusout name"]);
  });

  it("lets the text editor hear that its own host lost the focus", () => {
    byId("name").setAttribute("data-inline-editor", "true");
    const ended = vi.fn();
    byId("name").addEventListener("blur", ended);
    hold.setMode("tool");
    byId("name").focus();
    heard = [];
    byId("name").blur();
    expect(ended).toHaveBeenCalledOnce();
    expect(heard).toEqual(["blur name"]);
  });
});

describe("a page hold in the app's own document", () => {
  let outside: string[];
  let field: HTMLElement;
  const onOutside = (event: Event): void => { outside.push(event.type); };

  beforeEach(() => {
    outside = [];
    const root = byId("nudge-ui-root");
    field = document.createElement("input");
    root.attachShadow({ mode: "open" }).append(field);
    install(root);
    hold.setMode("app");
    for (const type of ["pointerdown", "click", "focusin"]) document.addEventListener(type, onOutside);
  });

  afterEach(() => {
    for (const type of ["pointerdown", "click", "focusin"]) document.removeEventListener(type, onOutside);
  });

  it("keeps presses and focus in the panel from the app, while the panel hears them", () => {
    byId("name").focus();
    heard = [];
    outside = [];
    const pressed = vi.fn();
    field.addEventListener("pointerdown", pressed);
    press(field);
    field.focus();
    field.click();
    expect(pressed).toHaveBeenCalledOnce();
    expect(outside).toEqual([]);
    expect(heard.filter((entry) => entry.endsWith(" name"))).toEqual([]);
  });

  it("holds the pointer when it goes to the panel, not when it leaves the window", () => {
    movePointer("item", "nudge-ui-root");
    expect(heard).not.toContain("mouseout item");
    movePointer("nudge-ui-root", "item");
    movePointer("item", null);
    expect(heard).toContain("mouseout item");
  });

  it("lets a press in the app close things again", () => {
    byId("name").focus();
    press(field);
    field.focus();
    heard = [];
    outside = [];
    press(byId("text"));
    expect(document.activeElement).toBe(byId("name"));
    expect(outside).toEqual(["pointerdown"]);
    byId("name").blur();
    expect(heard).toContain("blur name");
  });

  it("stops shielding the panel once disposed", () => {
    hold.dispose();
    press(field);
    expect(outside).toEqual(["pointerdown"]);
  });
});
