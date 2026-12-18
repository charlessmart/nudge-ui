import { installOwnedStylesheet } from "../runtime/ownedStylesheets.ts";
import { DRAG_ARTIFACT_ATTR, DRAG_ARTIFACT_ROLE, getDropAttemptAtPoint, type DropAttempt } from "./structuralGestures.ts";

/**
 * Lifts a dragged element out of the page while it moves. A copy follows the pointer; while the drop would land
 * somewhere new, the element leaves the layout and an invisible copy fills that slot, so the page reflows around it
 * before release. Without such a drop the element keeps its own box, invisible, so nothing shifts until the pointer
 * finds a new place. Nothing here is a change: the move is still recorded by `moveElement` once the preview is gone.
 *
 * Limits of the copies, which are clones of the element's DOM:
 * - `::before`/`::after` content is not frozen into the pointer copy, so decoration that depends on the element's
 *   ancestors can drop out of it; `<canvas>` copies are blank and media copies show their poster or first frame.
 * - The slot copy is inserted into the page's own (framework-owned) DOM for the length of the drag, where an app's
 *   `MutationObserver` can see it. It carries no identity attributes and is removed before the move is recorded.
 */
export interface DragPreview {
  update(point: Point): DropAttempt;
  slotRect(): DOMRect | null;
  finish(): DropAttempt;
  dispose(): void;
}

interface Point {
  x: number;
  y: number;
}

const SOURCE_ATTR = "data-nudge-ui-drag-source";
const SHEET_KEY = "nudge-ui-drag-preview";
const { placeholder: PLACEHOLDER, ghost: GHOST } = DRAG_ARTIFACT_ROLE;
/** Freezing styles reads every property of every node; past this many nodes the rest keep only their class rules. */
const FROZEN_NODE_LIMIT = 400;

const IDENTITY_ATTRIBUTES = new Set(["data-cid", "data-src", "data-cprops", "data-cstyle", "data-renderer-id", "data-test", "data-testid", "id", "name", "autofocus", "for"]);

function isIdentityAttribute(name: string): boolean {
  return IDENTITY_ATTRIBUTES.has(name) || name.startsWith("data-nudge");
}

const PREVIEW_CSS = `
  [${SOURCE_ATTR}="lifted"] { display: none !important; }
  [${SOURCE_ATTR}="home"],
  [${SOURCE_ATTR}="home"] *,
  [${DRAG_ARTIFACT_ATTR}="${PLACEHOLDER}"],
  [${DRAG_ARTIFACT_ATTR}="${PLACEHOLDER}"] * {
    visibility: hidden !important;
    pointer-events: none !important;
  }
  [${DRAG_ARTIFACT_ATTR}="${PLACEHOLDER}"],
  [${DRAG_ARTIFACT_ATTR}="${PLACEHOLDER}"] * {
    transition: none !important;
    animation: none !important;
  }
  [${DRAG_ARTIFACT_ATTR}="${GHOST}"] {
    position: fixed !important;
    right: auto !important;
    bottom: auto !important;
    margin: 0 !important;
    box-sizing: border-box !important;
    min-width: 0 !important;
    min-height: 0 !important;
    max-width: none !important;
    max-height: none !important;
    transform: none !important;
    rotate: none !important;
    scale: none !important;
    z-index: 2147483647 !important;
    opacity: 0.88 !important;
    filter: drop-shadow(0 8px 18px rgb(0 0 0 / 18%)) !important;
  }
  [${DRAG_ARTIFACT_ATTR}="${GHOST}"],
  [${DRAG_ARTIFACT_ATTR}="${GHOST}"] * {
    visibility: visible !important;
    pointer-events: none !important;
    transition: none !important;
    animation: none !important;
  }
`;

function standIn(source: HTMLElement, role: string): HTMLElement {
  const clone = source.cloneNode(true) as HTMLElement;
  for (const element of [clone, ...Array.from(clone.querySelectorAll("*"))]) {
    for (const name of element.getAttributeNames()) {
      if (isIdentityAttribute(name)) element.removeAttribute(name);
    }
    if (element.localName === "iframe") {
      element.removeAttribute("src");
      element.removeAttribute("srcdoc");
    }
    element.removeAttribute("autoplay");
  }
  clone.setAttribute(DRAG_ARTIFACT_ATTR, role);
  clone.setAttribute("aria-hidden", "true");
  clone.setAttribute("inert", "");
  return clone;
}

function inlineStyleOf(element: Element): CSSStyleDeclaration | null {
  return "style" in element ? (element as Element & ElementCSSInlineStyle).style : null;
}

function freezeStyles(source: Element, clone: Element, budget: { nodes: number }): void {
  if (budget.nodes <= 0) return;
  budget.nodes -= 1;
  const view = source.ownerDocument.defaultView;
  const style = inlineStyleOf(clone);
  if (view && style) {
    const computed = view.getComputedStyle(source);
    let cssText = "";
    for (let index = 0; index < computed.length; index += 1) {
      const name = computed[index]!;
      cssText += `${name}:${computed.getPropertyValue(name)};`;
    }
    style.cssText = cssText;
  }
  const sourceChildren = source.children;
  const cloneChildren = clone.children;
  for (let index = 0; index < sourceChildren.length && index < cloneChildren.length; index += 1) {
    freezeStyles(sourceChildren[index]!, cloneChildren[index]!, budget);
  }
}

function sameDrop(left: DropAttempt, right: DropAttempt): boolean {
  if (!left.drop || !right.drop) return left.drop === right.drop;
  return left.drop.parent === right.drop.parent && left.drop.before === right.drop.before;
}

function containsPoint(rect: DOMRect, point: Point): boolean {
  return rect.width > 0 && rect.height > 0
    && point.x >= rect.left && point.x <= rect.left + rect.width
    && point.y >= rect.top && point.y <= rect.top + rect.height;
}

export function startDragPreview(dragged: HTMLElement, grabPoint: Point): DragPreview {
  const doc = dragged.ownerDocument;
  const rect = dragged.getBoundingClientRect();

  const placeholder = standIn(dragged, PLACEHOLDER);
  const ghost = standIn(dragged, GHOST);
  freezeStyles(dragged, ghost, { nodes: FROZEN_NODE_LIMIT });
  ghost.style.setProperty("width", `${rect.width}px`, "important");
  ghost.style.setProperty("height", `${rect.height}px`, "important");
  ghost.style.setProperty("left", `${rect.left}px`, "important");
  ghost.style.setProperty("top", `${rect.top}px`, "important");
  ghost.style.setProperty("translate", "0px 0px", "important");

  const removeStyles = installOwnedStylesheet(doc, SHEET_KEY, PREVIEW_CSS);
  (doc.body ?? doc.documentElement).append(ghost);
  dragged.setAttribute(SOURCE_ATTR, "home");

  const placed = ghost.getBoundingClientRect();
  ghost.style.setProperty("left", `${2 * rect.left - placed.left}px`, "important");
  ghost.style.setProperty("top", `${2 * rect.top - placed.top}px`, "important");

  let lastAttempt: DropAttempt = { drop: null, rejection: null };
  let disposed = false;

  function moveGhost(point: Point): void {
    ghost.style.setProperty("translate", `${point.x - grabPoint.x}px ${point.y - grabPoint.y}px`, "important");
  }

  function showSlot(parent: Node, before: Node | null): void {
    if (placeholder.parentNode !== parent || placeholder.nextSibling !== before) parent.insertBefore(placeholder, before);
    dragged.setAttribute(SOURCE_ATTR, "lifted");
  }

  function returnHome(): void {
    placeholder.remove();
    dragged.setAttribute(SOURCE_ATTR, "home");
  }

  function show(attempt: DropAttempt): void {
    lastAttempt = attempt;
    if (attempt.drop) showSlot(attempt.drop.parent, attempt.drop.before);
    else returnHome();
  }

  function settle(point: Point, attempt: DropAttempt): void {
    const shown = lastAttempt;
    show(attempt);
    if (sameDrop(attempt, shown)) return;
    const check = getDropAttemptAtPoint(doc, dragged, point.x, point.y);
    if (sameDrop(check, attempt)) return;
    show(check);
    const again = getDropAttemptAtPoint(doc, dragged, point.x, point.y);
    if (!sameDrop(again, check)) show(attempt);
  }

  function update(point: Point): DropAttempt {
    if (disposed) return lastAttempt;
    if (!(lastAttempt.drop && containsPoint(placeholder.getBoundingClientRect(), point))) {
      settle(point, getDropAttemptAtPoint(doc, dragged, point.x, point.y));
    }
    moveGhost(point);
    return lastAttempt;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    placeholder.remove();
    ghost.remove();
    dragged.removeAttribute(SOURCE_ATTR);
    removeStyles();
  }

  return {
    update,
    slotRect: () => (!disposed && lastAttempt.drop ? placeholder.getBoundingClientRect() : null),
    finish() {
      const shown = lastAttempt;
      dispose();
      return shown;
    },
    dispose,
  };
}
