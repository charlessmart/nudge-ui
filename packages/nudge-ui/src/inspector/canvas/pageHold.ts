import { FLOW_REPLAYING_GLOBAL } from "../flows/replay.ts";
import { isInlineEditorTarget, isUserClick } from "../overlay/clickPolicy.ts";

/** `tool`: a Nudge tool has the pointer. `app`: the app may be used, next to Nudge. `off`: it is used without Nudge in sight. */
export type PageHoldMode = "off" | "app" | "tool";

export interface PageHold {
  setMode(mode: PageHoldMode): void;
  dispose(): void;
}

export interface PageHoldOptions {
  /** Nudge's mount when it shares the app's document; null when the app has a frame to itself. */
  readonly panel: HTMLElement | null;
  readonly trusts?: (event: Event) => boolean;
}

interface Boundary {
  /** Where the app still thinks the pointer is, innermost first; null while it knows the truth. */
  believed: readonly Element[] | null;
  outHeld: boolean;
  overHeld: boolean;
}

const FOCUS_EVENTS = ["blur", "focusout", "focus", "focusin"] as const;
const BOUNDARY_EVENTS = [
  "pointerout", "pointerleave", "pointerover", "pointerenter",
  "mouseout", "mouseleave", "mouseover", "mouseenter",
] as const;
/** Without pointerup and mouseup: the panel's own sliders and drags listen for those on the document. */
const PANEL_EVENTS = ["pointerdown", "mousedown", "click", "touchstart", "focusin", "focusout"] as const;

/** Not `instanceof`: an element the editor reached first belongs to the editor's window. */
function isElement(node: EventTarget | undefined): node is Element {
  return (node as Partial<Node> | undefined)?.nodeType === 1;
}

function elementsIn(event: Event): Element[] {
  return event.composedPath().filter(isElement);
}

/**
 * Keeps what is open in the app open while the pointer or the focus is with Nudge: the app is not told that
 * they left. What it was not told is made up for once the app is used again, or when Nudge closes.
 *
 * Install it after Nudge's own window listeners for these events, which would otherwise be held back too.
 */
export function installPageHold({ panel, trusts = isUserClick }: PageHoldOptions): PageHold {
  const editor = panel || window.parent === window ? null : window.parent;
  let mode: PageHoldMode = "off";
  /** The element whose blur the app has not heard. */
  let unheardBlur: Element | null = null;
  /** The element whose focus the app has not heard. */
  let unheardFocus: Element | null = null;
  let unheardWindowBlur = false;
  let blurHeld = false;
  let focusHeld = false;
  let givingBack = false;
  let telling = false;
  let pressedNudge = false;
  const pointer: Boundary = { believed: null, outHeld: false, overHeld: false };
  const mouse: Boundary = { believed: null, outHeld: false, overHeld: false };

  const fromPanel = (event: Event): boolean => panel !== null && event.composedPath().includes(panel);
  const ignores = (event: Event): boolean => mode === "off" || telling || fromPanel(event) || !trusts(event)
    || (window as Window & { [FLOW_REPLAYING_GLOBAL]?: boolean })[FLOW_REPLAYING_GLOBAL] === true;

  function tell(target: Element, event: Event): void {
    telling = true;
    try {
      target.dispatchEvent(event);
    } finally {
      telling = false;
    }
  }

  function tellBlur(element: Element, relatedTarget: Element | null): void {
    tell(element, new FocusEvent("blur", { composed: true, relatedTarget }));
    tell(element, new FocusEvent("focusout", { bubbles: true, composed: true, relatedTarget }));
  }

  /** The press has to tell: the blur it causes names no related target, and a frame still has the focus by then. */
  function focusGoesToNudge(event: FocusEvent): boolean {
    if (pressedNudge) return true;
    if (panel) return event.relatedTarget === panel;
    return !document.hasFocus() && editor?.document.hasFocus() === true;
  }

  function holdsWindowFocus(event: FocusEvent): boolean {
    // In a shared document this is another window taking the focus, which Nudge's own listeners need to hear.
    if (panel) return false;
    if (event.type === "blur") {
      const held = mode === "tool" || focusGoesToNudge(event);
      if (held) unheardWindowBlur = true;
      return held;
    }
    const redundant = unheardWindowBlur;
    unheardWindowBlur = false;
    return redundant || mode === "tool";
  }

  function holdsBlur(element: Element, event: FocusEvent): boolean {
    if (element === unheardFocus) {
      unheardFocus = null;
      return true;
    }
    if (mode !== "tool" && !focusGoesToNudge(event)) return false;
    unheardBlur ??= element;
    return true;
  }

  function holdsFocus(element: Element): boolean {
    if (element === unheardBlur) {
      unheardBlur = null;
      return true;
    }
    if (mode === "tool") {
      unheardFocus = element;
      return true;
    }
    const left = unheardBlur;
    unheardBlur = null;
    if (left?.isConnected) tellBlur(left, element);
    return false;
  }

  function onFocusEvent(event: FocusEvent): void {
    if (event.target === window) {
      if (givingBack) unheardWindowBlur = false;
      if (givingBack || (!ignores(event) && holdsWindowFocus(event))) event.stopImmediatePropagation();
      return;
    }
    const element = event.composedPath()[0];
    if (!isElement(element)) return;
    if (givingBack && !fromPanel(event)) {
      event.stopImmediatePropagation();
      return;
    }
    if (ignores(event)) return;
    if (event.type === "blur") blurHeld = holdsBlur(element, event);
    if (event.type === "focus") focusHeld = holdsFocus(element);
    // The text editor ends on its host's blur, which nothing further out hears.
    if ((event.type === "blur" || event.type === "focus") && isInlineEditorTarget(element)) return;
    const leaving = event.type === "blur" || event.type === "focusout";
    if (leaving ? blurHeld : focusHeld) event.stopImmediatePropagation();
  }

  /** Puts the focus back where the app thinks it is, so that everything after this is the browser's own doing. */
  function giveFocusBack(): void {
    const element = unheardBlur;
    const stray = unheardFocus;
    unheardBlur = null;
    unheardFocus = null;
    givingBack = true;
    try {
      if (element?.isConnected) (element as HTMLElement | SVGElement).focus({ preventScroll: true });
      else if (stray?.matches(":focus")) (stray as HTMLElement | SVGElement).blur();
    } finally {
      givingBack = false;
    }
    if (element?.isConnected && !element.matches(":focus")) tellBlur(element, null);
  }

  function boundaryOf(event: Event): Boundary {
    return event.type.startsWith("pointer") ? pointer : mouse;
  }

  /** Moves the pointer, as far as the app knows, from where it was last heard to where it is. */
  function catchUp(boundary: Boundary, to: readonly Element[], point?: MouseEvent): void {
    const from = boundary.believed?.filter((element) => element.isConnected);
    boundary.believed = null;
    if (!from) return;
    const left = from[0] ?? null;
    const entered = to[0] ?? null;
    if (left === entered) return;
    const family = boundary === pointer ? "pointer" : "mouse";
    const send = (target: Element, kind: string, relatedTarget: Element | null): void => {
      const bubbles = kind === "out" || kind === "over";
      const init = { bubbles, composed: bubbles, relatedTarget, clientX: point?.clientX, clientY: point?.clientY };
      tell(target, family === "pointer" && typeof PointerEvent === "function"
        ? new PointerEvent(`pointer${kind}`, { ...init, pointerType: "mouse", isPrimary: true })
        : new MouseEvent(`${family}${kind}`, init));
    };
    if (left) {
      send(left, "out", entered);
      for (const element of from) if (!element.contains(entered)) send(element, "leave", entered);
    }
    if (entered) {
      send(entered, "over", left);
      for (const element of [...to].reverse()) if (!element.contains(left)) send(element, "enter", left);
    }
  }

  function onBoundaryEvent(event: MouseEvent): void {
    if (ignores(event)) return;
    // A finger leaves the page with every tap.
    if (mode === "app" && (event as Partial<PointerEvent>).pointerType === "touch") return;
    const boundary = boundaryOf(event);
    if (event.type.endsWith("out")) {
      const path = elementsIn(event);
      // Next to a frame there is only Nudge, and the frame sees no related target there.
      if (mode === "tool" || event.relatedTarget === panel) {
        boundary.believed ??= path;
        boundary.outHeld = true;
      } else {
        boundary.outHeld = boundary.believed !== null && boundary.believed[0] !== path[0];
        if (!boundary.outHeld) boundary.believed = null;
      }
    } else if (event.type.endsWith("over")) {
      boundary.overHeld = mode === "tool" || boundary.believed !== null;
      if (mode === "tool") boundary.believed ??= [];
      else catchUp(boundary, elementsIn(event), event);
    }
    const leaving = event.type.endsWith("out") || event.type.endsWith("leave");
    if (leaving ? boundary.outHeld : boundary.overHeld) event.stopImmediatePropagation();
  }

  function onMove(event: MouseEvent): void {
    const boundary = boundaryOf(event);
    if (boundary.believed && mode === "app" && !ignores(event)) catchUp(boundary, elementsIn(event), event);
  }

  function onPointerDown(event: PointerEvent): void {
    if (!trusts(event)) return;
    pressedNudge = fromPanel(event);
    if (mode !== "app" || ignores(event)) return;
    const path = elementsIn(event);
    catchUp(pointer, path, event);
    catchUp(mouse, path, event);
    giveFocusBack();
  }

  function onEditorPress(): void {
    pressedNudge = true;
  }

  // Between page loads the editor must not keep a frame alive through this listener.
  function watchEditor(): void {
    editor?.addEventListener("pointerdown", onEditorPress, true);
  }
  function unwatchEditor(): void {
    editor?.removeEventListener("pointerdown", onEditorPress, true);
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (!fromPanel(event)) pressedNudge = false;
  }

  function onPanelEvent(event: Event): void {
    event.stopPropagation();
  }

  function setMode(next: PageHoldMode): void {
    if (next === mode) return;
    mode = next;
    if (mode === "off") {
      catchUp(pointer, []);
      catchUp(mouse, []);
      giveFocusBack();
      unheardWindowBlur = false;
    } else if (mode === "app" && (panel ? document.activeElement !== panel : document.hasFocus())) {
      giveFocusBack();
    }
  }

  for (const type of FOCUS_EVENTS) window.addEventListener(type, onFocusEvent, true);
  for (const type of BOUNDARY_EVENTS) window.addEventListener(type, onBoundaryEvent, true);
  window.addEventListener("pointermove", onMove, true);
  window.addEventListener("mousemove", onMove, true);
  window.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("keydown", onKeyDown, true);
  for (const type of PANEL_EVENTS) panel?.addEventListener(type, onPanelEvent);
  watchEditor();
  window.addEventListener("pagehide", unwatchEditor);
  window.addEventListener("pageshow", watchEditor);

  return {
    setMode,
    dispose() {
      setMode("off");
      for (const type of FOCUS_EVENTS) window.removeEventListener(type, onFocusEvent, true);
      for (const type of BOUNDARY_EVENTS) window.removeEventListener(type, onBoundaryEvent, true);
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("mousemove", onMove, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      for (const type of PANEL_EVENTS) panel?.removeEventListener(type, onPanelEvent);
      unwatchEditor();
      window.removeEventListener("pagehide", unwatchEditor);
      window.removeEventListener("pageshow", watchEditor);
    },
  };
}
