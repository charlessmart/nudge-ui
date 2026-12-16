import type { FlowLocator, FlowStep } from "../../transport/flows.ts";
import { createVisibleDeadline } from "./visibleDeadline.ts";

export const DEFAULT_STEP_TIMEOUT_MS = 5000;

export interface ReplayResult {
  readonly ok: boolean;
  readonly durationMs: number;
  readonly failedStep?: number;
  readonly message?: string;
}

const IMPLICIT_ROLES: Readonly<Record<string, string>> = {
  button: "button,input[type=button],input[type=submit],input[type=reset],summary",
  link: "a[href],area[href]",
  textbox: "textarea,input:not([type]),input[type=text],input[type=email],input[type=tel],input[type=url],input[type=password],input[type=search]",
  searchbox: "input[type=search]",
  checkbox: "input[type=checkbox]",
  radio: "input[type=radio]",
  combobox: "select",
  heading: "h1,h2,h3,h4,h5,h6",
  dialog: "dialog",
  list: "ul,ol",
  listitem: "li",
  navigation: "nav",
  img: "img",
  main: "main",
};

function normalize(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

function accessibleName(element: Element): string {
  const document = element.ownerDocument;
  const label = element.getAttribute("aria-label");
  if (label) return label;
  const labelledBy = element.getAttribute("aria-labelledby");
  if (labelledBy) {
    const text = labelledBy.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    if (text.trim()) return text;
  }
  const field = element as HTMLInputElement;
  if (field.labels?.length) return [...field.labels].map((item) => item.textContent ?? "").join(" ");
  const tag = element.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    if (field.type === "submit" || field.type === "button") return field.value;
    return field.placeholder || element.getAttribute("title") || "";
  }
  return element.textContent || element.getAttribute("alt") || element.getAttribute("title") || "";
}

function isVisible(element: Element): boolean {
  return element.getClientRects().length > 0;
}

function candidatesFor(document: Document, locator: FlowLocator): Element[] {
  if (locator.selector) return [...document.querySelectorAll(locator.selector)];
  if (locator.testId) {
    return [...document.querySelectorAll(`[data-testid="${CSS.escape(locator.testId)}"],[data-test="${CSS.escape(locator.testId)}"]`)];
  }
  if (locator.role) {
    const implicit = IMPLICIT_ROLES[locator.role];
    return [...document.querySelectorAll(`[role="${CSS.escape(locator.role)}"]${implicit ? `,${implicit}` : ""}`)];
  }
  return [...document.querySelectorAll("body *")];
}

/**
 * Finds the visible element a step names; an exact name beats a partial one, then document order decides. Names and text
 * are matched before visibility, since asking for layout is the expensive part, and a text the page does not contain at
 * all is ruled out with one read of the body's text.
 */
export function locate(document: Document, locator: FlowLocator, { includeHidden = false }: { readonly includeHidden?: boolean } = {}): Element | null {
  const shown = includeHidden ? () => true : isVisible;
  if (locator.text) {
    const wanted = normalize(locator.text);
    if (!normalize(document.body?.textContent).includes(wanted)) return null;
    const containing = candidatesFor(document, locator).filter((element) => normalize(element.textContent).includes(wanted)).filter(shown);
    // The deepest match is what a person would point at; its ancestors contain the same text.
    const deepest = containing.filter((element) => !containing.some((other) => other !== element && element.contains(other)));
    return deepest.find((element) => normalize(element.textContent) === wanted) ?? deepest[0] ?? null;
  }
  const candidates = candidatesFor(document, locator);
  if (!locator.name) return candidates.find(shown) ?? null;
  const wanted = normalize(locator.name);
  const named = candidates.map((element) => ({ element, name: normalize(accessibleName(element)) }));
  return named.find((item) => item.name === wanted && shown(item.element))?.element
    ?? named.find((item) => item.name.includes(wanted) && shown(item.element))?.element
    ?? null;
}

/** What a step looks for, as a noun phrase: `a button named "Pay"`, `the text "Done"`. */
function describe(locator: FlowLocator): string {
  if (locator.selector) return `an element matching ${locator.selector}`;
  if (locator.testId) return `an element with test id "${locator.testId}"`;
  if (locator.role) {
    const article = /^[aeiou]/i.test(locator.role) ? "an" : "a";
    return `${article} ${locator.role}${locator.name ? ` named "${locator.name}"` : ""}${locator.text ? ` with the text "${locator.text}"` : ""}`;
  }
  return `the text "${locator.text ?? ""}"`;
}

function seconds(ms: number): string {
  const value = ms / 1000;
  return `${Number.isInteger(value) ? value : value.toFixed(1)} s`;
}

function editDistance(left: string, right: string): number {
  const a = left.slice(0, 64);
  const b = right.slice(0, 64);
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let row = 1; row <= a.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= b.length; column += 1) {
      current[column] = Math.min(
        previous[column]! + 1,
        current[column - 1]! + 1,
        previous[column - 1]! + (a[row - 1] === b[column - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length]!;
}

/** Lower is closer: edit distance relative to length, halved when one name contains the other. */
function distance(wanted: string, candidate: string): number {
  const score = editDistance(wanted, candidate) / Math.max(wanted.length, candidate.length, 1);
  return candidate.includes(wanted) || wanted.includes(candidate) ? score / 2 : score;
}

const NAMED_TEXT = "button,a[href],[role=button],[role=link],[role=tab],[role=menuitem],h1,h2,h3,h4,h5,h6,label,summary";

/** Up to three visible names on the page nearest to the one a step asked for, so a renamed control is easy to spot. */
export function closestNames(document: Document, locator: FlowLocator, limit = 3): string[] {
  const wanted = normalize(locator.name ?? locator.text);
  if (!wanted) return [];
  const pool = locator.role && locator.name ? candidatesFor(document, { role: locator.role }) : [...document.querySelectorAll(NAMED_TEXT)];
  const names = new Map<string, string>();
  for (const element of pool.slice(0, 500)) {
    const raw = (locator.role && locator.name ? accessibleName(element) : element.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!raw || raw.length > 80 || names.has(raw.toLowerCase()) || !isVisible(element)) continue;
    names.set(raw.toLowerCase(), raw);
  }
  return [...names.entries()]
    .map(([key, raw]) => ({ raw, score: distance(wanted, key) }))
    .sort((left, right) => left.score - right.score)
    .slice(0, limit)
    .map((item) => item.raw);
}

/**
 * Says why a step found nothing in words that point at the recipe, not at the app's speed: the usual cause is a page
 * that changed since the flow was written.
 */
export function missingTargetMessage(document: Document, locator: FlowLocator, timeoutMs: number): string {
  const what = describe(locator);
  if (locate(document, locator, { includeHidden: true })) {
    return `Found ${what}, but it stayed hidden for ${seconds(timeoutMs)}. The flow may be out of date.`;
  }
  const closest = locator.selector || locator.testId ? [] : closestNames(document, locator);
  const hint = closest.length > 0
    ? ` Closest on the page: ${closest.map((name) => `"${name}"`).join(", ")}.`
    : locator.role ? ` No ${locator.role} is visible on the page.` : "";
  return `Couldn't find ${what} after ${seconds(timeoutMs)}.${hint} The flow may be out of date.`;
}

function sleep(win: Window, ms: number): Promise<void> {
  return new Promise((resolve) => { win.setTimeout(resolve, ms); });
}

/** The frame's own constructor, so observers belong to its realm; absent in minimal test windows. */
function frameMutationObserver(win: Window): typeof MutationObserver | undefined {
  // SAFETY: a same-origin frame's window exposes its realm's DOM constructors; the property is read, never trusted.
  return (win as Window & { MutationObserver?: typeof MutationObserver }).MutationObserver;
}

/** How often a step looks again after the page changed. */
const MUTATION_CHECK_MS = 50;
/** How often it looks with no change seen, which catches an element revealed by CSS alone. */
const IDLE_CHECK_MS = 250;

async function waitForElement(win: Window, locator: FlowLocator, timeoutMs: number, enabled = false): Promise<Element> {
  const deadline = createVisibleDeadline(win.document, timeoutMs);
  let changed = true;
  let sinceCheck = 0;
  const Observer = frameMutationObserver(win);
  const observer = Observer ? new Observer(() => { changed = true; }) : null;
  observer?.observe(win.document, { subtree: true, childList: true, characterData: true, attributes: true });
  try {
    let element: Element | null = null;
    for (;;) {
      if (changed || sinceCheck >= IDLE_CHECK_MS || !observer) {
        changed = false;
        sinceCheck = 0;
        element = locate(win.document, locator);
        // SAFETY: `disabled` is read as a plain property; elements without it read undefined, which counts as enabled.
        if (element && !(enabled && (element as HTMLButtonElement).disabled)) return element;
      }
      if (deadline.expired()) {
        throw new Error(element
          ? `${describe(locator).replace(/^./, (letter) => letter.toUpperCase())} stayed disabled for ${seconds(timeoutMs)}.`
          : missingTargetMessage(win.document, locator, timeoutMs));
      }
      await sleep(win, MUTATION_CHECK_MS);
      sinceCheck += MUTATION_CHECK_MS;
    }
  } finally {
    observer?.disconnect();
  }
}

/** How long the page must go without structural change to count as rendered. */
export const READY_QUIET_MS = 300;
/** The most a replay waits for that, in visible time, before trying its first step anyway. */
export const READY_MAX_MS = 8000;

/**
 * Waits until the document has loaded and its DOM has stopped changing for a moment, so a step's deadline is not spent
 * while the application boots and its lazy route renders. Bounded, since some pages never stop changing; attribute-only
 * changes such as animated styles do not count. Time the tab spends hidden does not count either.
 */
export async function waitForAppReady(win: Window, quietMs = READY_QUIET_MS, maxMs = READY_MAX_MS): Promise<void> {
  const document = win.document;
  const deadline = createVisibleDeadline(document, maxMs);
  while (document.readyState !== "complete" && !deadline.expired()) await sleep(win, MUTATION_CHECK_MS);
  const Observer = frameMutationObserver(win);
  if (!Observer) return;
  let lastChange = deadline.elapsed();
  const observer = new Observer(() => { lastChange = deadline.elapsed(); });
  observer.observe(document, { subtree: true, childList: true, characterData: true });
  try {
    while (!deadline.expired()) {
      if (deadline.elapsed() - lastChange >= quietMs) return;
      await sleep(win, MUTATION_CHECK_MS);
    }
  } finally {
    observer.disconnect();
  }
}

type FrameEvents = Window & typeof globalThis;

function pressPointer(win: FrameEvents, element: Element, types: readonly string[]): void {
  const box = element.getBoundingClientRect();
  const position = { bubbles: true, cancelable: true, composed: true, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
  for (const type of types) {
    const PointerCtor = win.PointerEvent;
    element.dispatchEvent(type.startsWith("pointer") && PointerCtor
      ? new PointerCtor(type, { ...position, pointerType: "mouse", isPrimary: true })
      : new win.MouseEvent(type, position));
  }
}

function setNativeValue(win: FrameEvents, element: Element, value: string, focus: boolean): void {
  // Rich-text editors keep their text in the DOM rather than a value property.
  const editable = (element as HTMLElement).isContentEditable === true
    || element.getAttribute("contenteditable") === "true"
    || element.getAttribute("contenteditable") === "plaintext-only";
  if (editable) {
    setEditableText(win, element, value, focus);
    return;
  }
  const prototype = element.tagName === "TEXTAREA"
    ? win.HTMLTextAreaElement.prototype
    : element.tagName === "SELECT" ? win.HTMLSelectElement.prototype : win.HTMLInputElement.prototype;
  // Assigning through the prototype's setter is what makes a React-controlled field notice the change.
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(element, value);
  element.dispatchEvent(new win.Event("input", { bubbles: true }));
  element.dispatchEvent(new win.Event("change", { bubbles: true }));
}

/** Replaces a contenteditable's text the way typing does, so editors that read the DOM notice the change. */
function setEditableText(win: FrameEvents, element: Element, value: string, focus: boolean): void {
  if (focus) (element as HTMLElement).focus?.();
  const document = element.ownerDocument;
  const range = document.createRange();
  range.selectNodeContents(element);
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  const execCommand = (document as Document & { execCommand?: (name: string, ui: boolean, value: string) => boolean }).execCommand;
  if (typeof execCommand === "function" && execCommand.call(document, "insertText", false, value) && (element.textContent ?? "") === value) return;
  // Without the editing command, replace the text and still announce it as typed input.
  element.textContent = value;
  const InputEventCtor = win.InputEvent;
  element.dispatchEvent(InputEventCtor
    ? new InputEventCtor("input", { bubbles: true, inputType: "insertText", data: value })
    : new win.Event("input", { bubbles: true }));
}

async function runStep(win: FrameEvents, step: FlowStep, timeoutMs: number, focus: boolean): Promise<void> {
  if ("click" in step) {
    const element = await waitForElement(win, step.click, timeoutMs, true);
    // Lets a state update from the previous step settle, as the gap between two real clicks would.
    await sleep(win, 0);
    if (focus) (element as HTMLElement).focus?.();
    pressPointer(win, element, ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]);
  } else if ("hover" in step) {
    pressPointer(win, await waitForElement(win, step.hover, timeoutMs), ["pointerover", "mouseover", "pointermove", "mousemove"]);
  } else if ("fill" in step) {
    const element = await waitForElement(win, step.fill, timeoutMs, true);
    if (focus) (element as HTMLElement).focus?.();
    setNativeValue(win, element, step.value, focus);
  } else if ("select" in step) {
    setNativeValue(win, await waitForElement(win, step.select, timeoutMs, true), step.value, focus);
  } else if ("press" in step) {
    const target = step.on ? await waitForElement(win, step.on, timeoutMs) : win.document.activeElement ?? win.document.body;
    for (const type of ["keydown", "keyup"]) {
      target.dispatchEvent(new win.KeyboardEvent(type, { key: step.press, bubbles: true, cancelable: true, composed: true }));
    }
  } else if ("waitFor" in step) {
    await waitForElement(win, step.waitFor, step.timeoutMs ?? timeoutMs);
  } else {
    await sleep(win, Math.min(step.waitMs, timeoutMs));
  }
}

/** Marks the frame while steps run, so the renderer lets their clicks reach the application. */
export const FLOW_REPLAYING_GLOBAL = "__nudgeUiFlowReplaying";

/**
 * Runs a state's steps inside a same-origin frame, stopping at the first that fails. Unless the caller already did,
 * it first waits for the application to render, so step deadlines measure the page and not its boot.
 */
export async function replayFlowSteps(
  win: Window,
  steps: readonly FlowStep[],
  timeoutMs = DEFAULT_STEP_TIMEOUT_MS,
  { waitForReady = true, focus = true }: {
    readonly waitForReady?: boolean;
    /** Off for a hidden frame, which must not pull keyboard focus away from whatever the person is typing in. */
    readonly focus?: boolean;
  } = {},
): Promise<ReplayResult> {
  const started = Date.now();
  if (waitForReady && steps.length > 0) await waitForAppReady(win);
  const scope = win as Window & { [FLOW_REPLAYING_GLOBAL]?: boolean };
  scope[FLOW_REPLAYING_GLOBAL] = true;
  try {
    for (const [index, step] of steps.entries()) {
      try {
        await runStep(win as FrameEvents, step, timeoutMs, focus);
      } catch (error) {
        return {
          ok: false,
          durationMs: Date.now() - started,
          failedStep: index,
          message: `Step ${index + 1}: ${error instanceof Error ? error.message : "failed"}`,
        };
      }
    }
    return { ok: true, durationMs: Date.now() - started };
  } finally {
    scope[FLOW_REPLAYING_GLOBAL] = false;
  }
}
