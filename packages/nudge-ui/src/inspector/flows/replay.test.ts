// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FLOW_REPLAYING_GLOBAL, closestNames, locate, missingTargetMessage, replayFlowSteps, waitForAppReady } from "./replay.ts";

// jsdom lays nothing out, so every element would count as hidden.
Element.prototype.getClientRects = function getClientRects(this: Element) {
  return (this as HTMLElement).hidden ? [] as unknown as DOMRectList : [{}] as unknown as DOMRectList;
};

// jsdom has no CSS namespace.
vi.stubGlobal("CSS", { escape: (value: string) => value });

beforeEach(() => { document.body.innerHTML = ""; });

describe("locate", () => {
  it("finds by implicit role and accessible name, preferring the exact name", () => {
    document.body.innerHTML = `<button>Pay later</button><button aria-label="Pay">$</button><a href="/x">Pay</a>
      <label>Name <input id="name"></label><input placeholder="Email" id="email">`;
    expect(locate(document, { role: "button", name: "pay" })?.getAttribute("aria-label")).toBe("Pay");
    expect(locate(document, { role: "link", name: "Pay" })?.tagName).toBe("A");
    expect(locate(document, { role: "textbox", name: "Name" })?.id).toBe("name");
    expect(locate(document, { role: "textbox", name: "Email" })?.id).toBe("email");
  });

  it("skips hidden elements and returns the deepest element holding the text", () => {
    document.body.innerHTML = `<button hidden>Go</button><div id="outer"><span id="inner">Go now</span></div>`;
    expect(locate(document, { role: "button", name: "Go" })).toBeNull();
    expect(locate(document, { text: "go" })?.id).toBe("inner");
  });

  it("finds by test id and selector", () => {
    document.body.innerHTML = `<i data-testid="a"></i><b data-test="b"></b><u class="c"></u>`;
    expect(locate(document, { testId: "a" })?.tagName).toBe("I");
    expect(locate(document, { testId: "b" })?.tagName).toBe("B");
    expect(locate(document, { selector: ".c" })?.tagName).toBe("U");
  });
});

describe("replayFlowSteps", () => {
  it("drives clicks and fills, waiting for what appears and for buttons to enable", async () => {
    document.body.innerHTML = `<input id="field"><button id="go" disabled>Go</button>`;
    const field = document.getElementById("field") as HTMLInputElement;
    const go = document.getElementById("go") as HTMLButtonElement;
    const events: string[] = [];
    field.addEventListener("input", () => { events.push(`input:${field.value}`); go.disabled = false; });
    go.addEventListener("mousedown", () => events.push("mousedown"));
    go.addEventListener("click", () => {
      events.push(`replaying:${String((window as unknown as Record<string, unknown>)[FLOW_REPLAYING_GLOBAL])}`);
      window.setTimeout(() => { document.body.insertAdjacentHTML("beforeend", `<p role="alert">Done</p>`); }, 30);
    });
    const result = await replayFlowSteps(window, [
      { fill: { selector: "#field" }, value: "Ada" },
      { click: { role: "button", name: "Go" } },
      { waitFor: { role: "alert" } },
    ], 500);
    expect(result).toMatchObject({ ok: true });
    expect(events).toEqual(["input:Ada", "mousedown", "replaying:true"]);
    expect((window as unknown as Record<string, unknown>)[FLOW_REPLAYING_GLOBAL]).toBe(false);
  });

  it("fills a contenteditable editor as typing does", async () => {
    document.body.innerHTML = `<div id="editor" contenteditable="true"></div>`;
    const editor = document.getElementById("editor") as HTMLElement;
    const events: string[] = [];
    editor.addEventListener("input", () => { events.push(editor.textContent ?? ""); });
    const result = await replayFlowSteps(window, [{ fill: { selector: "#editor" }, value: "/" }], 500);
    expect(result).toMatchObject({ ok: true });
    expect(editor.textContent).toBe("/");
    expect(events).toEqual(["/"]);
  });

  it("does not take focus when filling a contenteditable for a hidden capture frame", async () => {
    document.body.innerHTML = `<div id="editor" contenteditable="true"></div>`;
    const editor = document.getElementById("editor") as HTMLElement;
    const focus = vi.spyOn(editor, "focus");
    const result = await replayFlowSteps(window, [{ fill: { selector: "#editor" }, value: "/" }], 500, { waitForReady: false, focus: false });
    expect(result).toMatchObject({ ok: true });
    expect(editor.textContent).toBe("/");
    expect(focus).not.toHaveBeenCalled();
  });

  it("reports which step failed and stops there", async () => {
    let clicked = false;
    document.body.innerHTML = `<button id="later">Later</button>`;
    document.getElementById("later")?.addEventListener("click", () => { clicked = true; });
    const result = await replayFlowSteps(window, [
      { waitMs: 1 },
      { click: { role: "button", name: "Missing" } },
      { click: { role: "button", name: "Later" } },
    ], 40);
    expect(result).toMatchObject({ ok: false, failedStep: 1 });
    expect(result.message).toContain('Step 2: Couldn\'t find a button named "Missing"');
    expect(result.message).toContain("The flow may be out of date.");
    expect(clicked).toBe(false);
  });

  it("says when a button never enables", async () => {
    document.body.innerHTML = `<button disabled>Go</button>`;
    const result = await replayFlowSteps(window, [{ click: { role: "button", name: "Go" } }], 30);
    expect(result.message).toContain("stayed disabled");
  });

  it("does not start a step's deadline until the page has rendered", async () => {
    // The app is still booting: the button arrives later than the step's whole budget.
    window.setTimeout(() => { document.body.insertAdjacentHTML("beforeend", "<p>Loading</p>"); }, 100);
    window.setTimeout(() => { document.body.insertAdjacentHTML("beforeend", "<button>Go</button>"); }, 200);
    const result = await replayFlowSteps(window, [{ click: { role: "button", name: "Go" } }], 50);
    expect(result).toMatchObject({ ok: true });
  });

  it("finds an element as soon as a change adds it, without waiting for the idle check", async () => {
    document.body.innerHTML = "";
    window.setTimeout(() => { document.body.insertAdjacentHTML("beforeend", "<h2>Ready</h2>"); }, 20);
    const started = Date.now();
    const result = await replayFlowSteps(window, [{ waitFor: { role: "heading", name: "Ready" } }], 2000, { waitForReady: false });
    expect(result).toMatchObject({ ok: true });
    expect(Date.now() - started).toBeLessThan(200);
  });
});

describe("waitForAppReady", () => {
  it("returns once the DOM has been quiet for the window", async () => {
    let changes = 0;
    const timer = window.setInterval(() => {
      if (changes++ < 4) document.body.insertAdjacentHTML("beforeend", "<i></i>");
    }, 40);
    const started = Date.now();
    await waitForAppReady(window, 120, 3000);
    window.clearInterval(timer);
    const waited = Date.now() - started;
    expect(changes).toBeGreaterThanOrEqual(4);
    expect(waited).toBeGreaterThanOrEqual(160 + 120 - 60);
    expect(waited).toBeLessThan(1500);
  });

  it("gives up at its bound on a page that never stops changing", async () => {
    const timer = window.setInterval(() => { document.body.insertAdjacentHTML("beforeend", "<i></i>"); }, 20);
    const started = Date.now();
    await waitForAppReady(window, 200, 300);
    window.clearInterval(timer);
    expect(Date.now() - started).toBeLessThan(800);
  });
});

describe("failure messages", () => {
  it("name the closest controls on the page and say the recipe may be stale, not that the app was slow", () => {
    document.body.innerHTML = "<button>Cancel</button><button>Save</button><button>Save change</button><a href=\"/x\">Save changes</a>";
    expect(closestNames(document, { role: "button", name: "Save changes" })).toEqual(["Save change", "Save", "Cancel"]);
    const message = missingTargetMessage(document, { role: "button", name: "Save changes" }, 5000);
    expect(message).toBe('Couldn\'t find a button named "Save changes" after 5 s. Closest on the page: "Save change", "Save", "Cancel". The flow may be out of date.');
  });

  it("say when the element exists but is hidden, and when nothing of that role is shown", () => {
    document.body.innerHTML = "<button hidden>Pay</button>";
    expect(missingTargetMessage(document, { role: "button", name: "Pay" }, 2500)).toBe('Found a button named "Pay", but it stayed hidden for 2.5 s. The flow may be out of date.');
    expect(missingTargetMessage(document, { role: "dialog" }, 1000)).toBe("Couldn't find a dialog after 1 s. No dialog is visible on the page. The flow may be out of date.");
  });

  it("rule out missing text with one read of the page", () => {
    document.body.innerHTML = "<div><p>Hello</p></div>";
    const spy = vi.spyOn(document, "querySelectorAll");
    expect(locate(document, { text: "Goodbye" })).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
