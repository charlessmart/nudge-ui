import type { SelectedElement } from "../selection/selectionStore.ts";
import {
  canContainElement as canContainStructuralElement,
  createStructuralDelete,
  createStructuralMove,
  createStructuralUnwrap,
  createStructuralWrap,
  getStructuralMoveLegality,
  getStructuralUnwrapLegality,
  getStructuralWrapLegality,
  type StructuralDelete,
  type StructuralMove,
  type StructuralUnwrap,
  type StructuralUnwrapProblem,
  type StructuralWrap,
  type StructuralWrapProblem,
} from "../projection/structuralProjection.ts";
import { isPageTarget } from "../selection/pageTarget.ts";
import { isDeletePreview } from "../projection/deletePreview.ts";
import { isWrapperElement, type WrapperDeclaration } from "../changes/wrapperIdentity.ts";
import { inspectRootInvocations } from "../componentSemantics/adapterRegistry.ts";
import { resolveSelectionTarget } from "../selection/selectionTarget.ts";

export type StructuralNudgeKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

/** Temporary, document-local insertion point; canonical moves capture durable rendered-instance refs instead. */
export interface DropLocation {
  parent: HTMLElement;
  before: Node | null;
  orientation: "horizontal" | "vertical";
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Why a release produced no move, phrased as a one-line message for the user. */
export interface DropRejection {
  message: string;
}

export interface DropAttempt {
  drop: DropLocation | null;
  /** Null when there is nothing worth explaining, such as releasing over the dragged element or its current slot. */
  rejection: DropRejection | null;
}

type DropCheck = { ok: true } | { ok: false; rejection: DropRejection | null };

/** Canonical moves address elements by their identity tags, so every participant needs them. */
function untrackedParticipant(elements: readonly (HTMLElement | null)[]): HTMLElement | null {
  return elements.find((element) => element && !element.getAttribute("data-cid")) ?? null;
}

function describeIllegalDrop(parent: HTMLElement): DropRejection | null {
  const display = parent.ownerDocument.defaultView?.getComputedStyle(parent).display;
  if (display === "inline") return { message: "Can't drop into an inline element" };
  return null;
}

function checkDrop(dragged: HTMLElement, parent: HTMLElement, before: Node | null): DropCheck {
  const legality = getStructuralMoveLegality(dragged, { parent, before });
  if (!legality.valid) return { ok: false, rejection: describeIllegalDrop(parent) };
  const untracked = untrackedParticipant([dragged, legality.sourceParent, parent, legality.before]);
  if (!untracked) return { ok: true };
  const message = untracked === dragged
    ? "Can't move this element: it isn't traced to your source"
    : untracked === legality.sourceParent
      ? "Can't move this element: its parent isn't traced to your source"
      : "Can't drop here: this element isn't traced to your source";
  return { ok: false, rejection: { message } };
}

/** Delegates to the guard shared with canonical capture and document replay. */
export function canContainElement(parent: HTMLElement, child: HTMLElement): boolean {
  return canContainStructuralElement(parent, child);
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
  right?: number;
  bottom?: number;
}

interface FlexItem {
  element: HTMLElement;
  rect: DOMRect;
}

interface FlexLine {
  top: number;
  bottom: number;
  items: FlexItem[];
}

function rightOf(rect: Box): number {
  return rect.right !== undefined && Number.isFinite(rect.right) ? rect.right : rect.left + rect.width;
}

function bottomOf(rect: Box): number {
  return rect.bottom !== undefined && Number.isFinite(rect.bottom) ? rect.bottom : rect.top + rect.height;
}

function isDisplayContents(element: HTMLElement): boolean {
  return element.ownerDocument.defaultView?.getComputedStyle(element).display === "contents";
}

/** A display: contents element generates no box, so its children are laid out by the nearest boxed ancestor. */
function layoutParent(element: HTMLElement): HTMLElement {
  let current = element;
  while (isDisplayContents(current) && current.parentElement) current = current.parentElement;
  return current;
}

/** Marks the inspector's own stand-ins for a dragged element: the slot that previews the reflow and the copy under the pointer. */
export const DRAG_ARTIFACT_ATTR = "data-nudge-ui";
export const DRAG_ARTIFACT_ROLE = { placeholder: "drag-placeholder", ghost: "drag-ghost" } as const;
const DRAG_ARTIFACT_ROLES: ReadonlySet<string> = new Set(Object.values(DRAG_ARTIFACT_ROLE));

/** A drag preview's stand-in, which is never a drop anchor or a laid-out sibling. */
export function isDragArtifact(node: Node | null): boolean {
  // SAFETY: nodeType 1 is ELEMENT_NODE; instanceof would miss elements from another frame's realm.
  return node?.nodeType === 1 && DRAG_ARTIFACT_ROLES.has((node as Element).getAttribute(DRAG_ARTIFACT_ATTR) ?? "");
}

/** The first node from `node` on that is neither the dragged element nor a stand-in for it. */
function skipDragStandIns(node: Node | null, dragged: HTMLElement): Node | null {
  let anchor = node;
  // Only elements are skipped, and an element's next sibling element is the slot after it.
  while (anchor && anchor.nodeType === 1 && (anchor === dragged || isDragArtifact(anchor))) {
    // SAFETY: nodeType 1 was checked in the loop condition, so the node is an Element.
    anchor = (anchor as Element).nextElementSibling;
  }
  return anchor;
}

/** Boxes laid out directly by `container`, looking through display: contents wrappers to their children. */
function layoutItems(container: HTMLElement): FlexItem[] {
  const HTMLElementConstructor = container.ownerDocument.defaultView!.HTMLElement;
  return Array.from(container.children).flatMap((child): FlexItem[] => {
    if (!(child instanceof HTMLElementConstructor) || isDragArtifact(child)) return [];
    return isDisplayContents(child) ? layoutItems(child) : [{ element: child, rect: child.getBoundingClientRect() }];
  });
}

/** The area a drop into `parent` targets; a display: contents parent spans its children because it has no box of its own. */
export function dropTargetRect(parent: HTMLElement): Box {
  if (!isDisplayContents(parent)) return parent.getBoundingClientRect();
  const rects = layoutItems(parent).map((item) => item.rect).filter((rect) => rect.width > 0 || rect.height > 0);
  if (rects.length === 0) return layoutParent(parent).getBoundingClientRect();
  const left = Math.min(...rects.map((rect) => rect.left));
  const top = Math.min(...rects.map((rect) => rect.top));
  const right = Math.max(...rects.map(rightOf));
  const bottom = Math.max(...rects.map(bottomOf));
  return { left, top, width: right - left, height: bottom - top, right, bottom };
}

type Axis = "x" | "y";

/** The direction a container lays out its children, read from its nearest boxed ancestor. */
interface Flow {
  axis: Axis;
  reverse: boolean;
  wrapped: boolean;
}

function flowOf(parent: HTMLElement): Flow {
  const style = parent.ownerDocument.defaultView?.getComputedStyle(layoutParent(parent));
  const flex = style?.display === "flex" || style?.display === "inline-flex";
  const direction = style?.flexDirection || "row";
  if (flex && direction.startsWith("row")) {
    return { axis: "x", reverse: direction === "row-reverse", wrapped: Boolean(style?.flexWrap && style.flexWrap !== "nowrap") };
  }
  return { axis: "y", reverse: flex && direction === "column-reverse", wrapped: false };
}

function isFlexRow(parent: HTMLElement): boolean {
  return flowOf(parent).axis === "x";
}

function isGrid(parent: HTMLElement): boolean {
  const display = parent.ownerDocument.defaultView?.getComputedStyle(layoutParent(parent)).display;
  return display === "grid" || display === "inline-grid";
}

function startOf(rect: Box, axis: Axis): number {
  return axis === "x" ? rect.left : rect.top;
}

function endOf(rect: Box, axis: Axis): number {
  return axis === "x" ? rightOf(rect) : bottomOf(rect);
}

function hasBox(rect: Box): boolean {
  return rect.width > 0 || rect.height > 0;
}

/** Visual lines of a wrapped flex row, grouped by vertical overlap so `order` and `wrap-reverse` need no special case. */
function flexLines(parent: HTMLElement): FlexLine[] {
  const lines: FlexLine[] = [];
  for (const { element: child, rect } of layoutItems(layoutParent(parent))) {
    if (!hasBox(rect)) continue;
    const bottom = bottomOf(rect);
    const line = lines.find((candidate) => rect.top < candidate.bottom && bottom > candidate.top);
    if (line) {
      line.items.push({ element: child, rect });
      line.top = Math.min(line.top, rect.top);
      line.bottom = Math.max(line.bottom, bottom);
    } else {
      lines.push({ top: rect.top, bottom, items: [{ element: child, rect }] });
    }
  }
  return lines;
}

function flexLineNearest(lines: readonly FlexLine[], y: number): FlexLine | null {
  let nearest: FlexLine | null = null;
  let nearestDistance = Infinity;
  for (const line of lines) {
    const distance = y < line.top ? line.top - y : y > line.bottom ? y - line.bottom : 0;
    if (distance < nearestDistance) {
      nearest = line;
      nearestDistance = distance;
    }
  }
  return nearest;
}

function lastLaidOutChild(parent: HTMLElement): Element | null {
  let child = parent.lastElementChild;
  while (child && isDragArtifact(child)) child = child.previousElementSibling;
  return child;
}

/** `centre` places the guide along the parent's axis, such as the middle of a gap; `span` limits a vertical guide to one line of a wrapped row instead of the whole container. */
function lineFor(
  parent: HTMLElement,
  before: Node | null,
  centre?: number,
  span?: Pick<FlexLine, "top" | "bottom">,
): Pick<DropLocation, "orientation" | "left" | "top" | "width" | "height"> {
  const { axis, reverse } = flowOf(parent);
  // A flex row's guide sits in the row's own box, which a display: contents parent shares with its siblings.
  const parentRect = axis === "x" ? layoutParent(parent).getBoundingClientRect() : dropTargetRect(parent);
  // SAFETY: before.nodeType === 1 was checked above, so it is an HTMLElement.
  const beforeElement = before?.nodeType === 1 ? before as HTMLElement : null;
  const reference = beforeElement ?? lastLaidOutChild(parent);
  const referenceRect = reference?.getBoundingClientRect();
  const parentRight = rightOf(parentRect);
  const parentBottom = bottomOf(parentRect);
  const horizontalInset = Math.min(8, Math.max(2, parentRect.width / 12));

  if (axis === "x") {
    const intendedLeft = centre ?? (beforeElement
      ? (reverse ? rightOf(referenceRect ?? parentRect) : referenceRect?.left ?? parentRect.left)
      : (reverse ? referenceRect?.left ?? parentRect.left : rightOf(referenceRect ?? parentRect)));
    const top = span?.top ?? parentRect.top;
    const height = span ? span.bottom - span.top : parentRect.height;
    const verticalInset = span ? 0 : Math.min(8, Math.max(2, height / 12));
    return {
      orientation: "vertical",
      left: Math.max(parentRect.left + 2, Math.min(intendedLeft, parentRight - 2)),
      top: top + verticalInset,
      width: 4,
      height: Math.max(0, height - verticalInset * 2),
    };
  }

  const intendedTop = centre ?? (beforeElement
    ? (reverse ? bottomOf(referenceRect ?? parentRect) : referenceRect?.top ?? parentRect.top)
    : referenceRect ? (reverse ? referenceRect.top : bottomOf(referenceRect)) : parentRect.top + 8);
  return {
    orientation: "horizontal",
    left: parentRect.left + horizontalInset,
    top: Math.max(parentRect.top + 4, Math.min(intendedTop, parentBottom - 4)),
    width: Math.max(0, parentRect.width - horizontalInset * 2),
    height: 4,
  };
}

const NO_DROP: DropAttempt = { drop: null, rejection: null };

function attemptAt(
  dragged: HTMLElement,
  parent: HTMLElement,
  before: Node | null,
  centre?: number,
  span?: Pick<FlexLine, "top" | "bottom">,
): DropAttempt {
  // The dragged element keeps its slot in the DOM, so an insertion before it means the slot after it; a preview's stand-in is never an anchor.
  const anchor = skipDragStandIns(before, dragged);
  const check = checkDrop(dragged, parent, anchor);
  if (!check.ok) return { drop: null, rejection: check.rejection };
  return { drop: { parent, before: anchor, ...lineFor(parent, anchor, centre, span) }, rejection: null };
}

/** Inserts among the container's children at the pointer; display: contents wrappers own their children. */
function slotAtPoint(container: HTMLElement, dragged: HTMLElement, x: number, y: number): DropAttempt {
  const { axis, reverse, wrapped } = flowOf(container);
  const line = wrapped ? flexLineNearest(flexLines(container), y) : null;
  const items = (line?.items ?? layoutItems(container))
    .filter((item) => item.element !== dragged && hasBox(item.rect))
    .sort((left, right) => startOf(left.rect, axis) - startOf(right.rect, axis));
  if (items.length === 0) return attemptAt(dragged, container, null);
  const position = axis === "x" ? x : y;
  const nextIndex = items.findIndex((item) => (startOf(item.rect, axis) + endOf(item.rect, axis)) / 2 > position);
  const previous = nextIndex === -1 ? items.at(-1) : items[nextIndex - 1];
  const next = nextIndex === -1 ? undefined : items[nextIndex];
  const centre = previous && next
    ? (endOf(previous.rect, axis) + startOf(next.rect, axis)) / 2
    : next ? startOf(next.rect, axis) : endOf(previous!.rect, axis);
  // Visual order runs against DOM order in a reversed flow, so the DOM anchor is the visually earlier neighbour.
  const [anchor, afterAnchor] = reverse
    ? previous ? [previous.element, false] : [next!.element, true]
    : next ? [next.element, false] : [previous!.element, true];
  const parent = anchor.parentElement;
  if (!parent) return NO_DROP;
  return attemptAt(dragged, parent, afterAnchor ? anchor.nextElementSibling : anchor, centre, line ?? undefined);
}

/** Beside `element` in its nearest parent that may hold the dragged element, on the side of the pointer along that parent's axis. */
function besideAtPoint(element: HTMLElement, dragged: HTMLElement, x: number, y: number): DropAttempt {
  let candidate: HTMLElement | null = element;
  while (candidate) {
    const parent: HTMLElement | null = candidate.parentElement;
    if (parent && canContainElement(parent, dragged) && candidate !== dragged && !dragged.contains(candidate)) {
      const { axis, reverse, wrapped } = flowOf(parent);
      const rect = dropTargetRect(candidate);
      const position = axis === "x" ? x : y;
      const beforeCandidate = (position < (startOf(rect, axis) + endOf(rect, axis)) / 2) !== reverse;
      const before = beforeCandidate ? candidate : candidate.nextElementSibling;
      if (!wrapped) return attemptAt(dragged, parent, before);
      // The DOM neighbour after a line's last item sits on the next line, so draw the guide beside the hovered item.
      const line = flexLines(parent).find((entry) => entry.items.some((item) => item.element === candidate));
      return attemptAt(dragged, parent, before, beforeCandidate !== reverse ? rect.left : rightOf(rect), line);
    }
    candidate = parent;
  }
  return NO_DROP;
}

/** The pointer is near `element`'s leading or trailing edge along its parent's axis, where a drop goes beside it. */
function inEdgeBand(element: HTMLElement, x: number, y: number): boolean {
  const axis = element.parentElement ? flowOf(element.parentElement).axis : "y";
  const rect = dropTargetRect(element);
  const size = axis === "x" ? rect.width : rect.height;
  const position = axis === "x" ? x : y;
  const band = Math.min(24, Math.max(8, size * 0.3));
  return position - startOf(rect, axis) <= band || endOf(rect, axis) - position <= band;
}

/** SVG and MathML descendants are not HTML containers, so they drop relative to their nearest HTML ancestor. */
function htmlElementAtPoint(doc: Document, x: number, y: number): HTMLElement | null {
  const HTMLElementConstructor = doc.defaultView!.HTMLElement;
  let element = doc.elementFromPoint(x, y);
  while (element && !(element instanceof HTMLElementConstructor)) element = element.parentElement;
  return element;
}

/** Anchors on the element hover would select: beside it at a container edge, otherwise among the container's children at the pointer. */
export function getDropAttemptAtPoint(doc: Document, dragged: HTMLElement, x: number, y: number): DropAttempt {
  const underPointer = htmlElementAtPoint(doc, x, y);
  // Checked before promotion, which could lift the hovered element out of the dragged one.
  if (!underPointer || dragged.contains(underPointer)) return NO_DROP;
  const hovered = resolveSelectionTarget(underPointer) ?? underPointer;
  const nearest = resolveSelectionTarget(underPointer, "deep") ?? underPointer;
  let rejection: DropRejection | null = null;
  // Hover promotes to an interactive ancestor, but a container inside one, such as a clickable card's body, still takes drops.
  for (const container of new Set([hovered, nearest])) {
    if (inEdgeBand(container, x, y) || !canContainElement(container, dragged)) continue;
    const slot = slotAtPoint(container, dragged, x, y);
    if (slot.drop) return slot;
    rejection ??= slot.rejection;
  }
  const beside = besideAtPoint(hovered, dragged, x, y);
  return beside.drop || beside.rejection ? beside : { drop: null, rejection };
}

export function moveElement(node: HTMLElement, destination: DropLocation): StructuralMove | null {
  if (isPageTarget(node)) return null;
  if (!getStructuralMoveLegality(node, destination).valid) return null;
  return createStructuralMove(node, destination);
}

/** Reorder only same-parent siblings; horizontal movement needs a flex row or a grid. */
export function nudgeElement(node: HTMLElement, key: StructuralNudgeKey): StructuralMove | null {
  const parent = node.parentElement;
  if (!parent || !node.isConnected) return null;
  if ((key === "ArrowLeft" || key === "ArrowRight") && !isFlexRow(parent) && !isGrid(parent)) return null;
  const moveEarlier = key === "ArrowUp" || key === "ArrowLeft";
  // Hidden deletes are skipped, or a nudge past one would seem to do nothing.
  const step = (element: Element | null): Element | null => moveEarlier ? element?.previousElementSibling ?? null : element?.nextElementSibling ?? null;
  let sibling = step(node);
  while (sibling && isDeletePreview(sibling)) sibling = step(sibling);
  if (!sibling) return null;
  const before = moveEarlier ? sibling : sibling.nextElementSibling;
  return moveElement(node, { parent, before, ...lineFor(parent, before) });
}

export function deleteElement(selected: SelectedElement): StructuralDelete | null {
  const node = selected.domElement;
  // A wrapper only exists in the preview; undo or revert the wrap to remove it.
  if (isPageTarget(node) || isWrapperElement(node) || !node.parentElement || !node.isConnected) return null;
  return createStructuralDelete(node);
}

export interface WrapAttempt {
  change: StructuralWrap | null;
  /** Why nothing was wrapped, phrased as a one-line message for the user. */
  rejection: DropRejection | null;
}

const WRAP_PROBLEMS = {
  "empty": "Select the elements to wrap",
  "not-siblings": "Select elements that share a parent to wrap them",
  "not-adjacent": "Select elements that sit next to each other to wrap them",
  "text-between": "Can't wrap these elements: there's text between them",
  "illegal-parent": "A wrapper can't go inside this element",
} satisfies Record<StructuralWrapProblem, string>;

function rejectWrap(message: string): WrapAttempt {
  return { change: null, rejection: { message } };
}

/** Explicit uses of one component share its root's tags, so the outermost callsite is what tells repeats apart. */
function placementSite(element: Element): string | null {
  // SAFETY: wrap candidates are element children of an HTML parent, so they are HTMLElements of that document.
  const roots = inspectRootInvocations(element as HTMLElement);
  return roots?.at(-1)?.callsiteId ?? element.getAttribute("data-src");
}

/** Items a loop renders from one place have no JSX of their own, so only all of them can share a wrapper. */
function wrapsPartOfList(parent: HTMLElement, elements: readonly HTMLElement[]): boolean {
  const selected = new Set<Element>(elements);
  const sites = new Set(elements.map(placementSite).filter((site): site is string => site !== null));
  return Array.from(parent.children).some((child) => {
    const site = placementSite(child);
    return !selected.has(child) && site !== null && sites.has(site);
  });
}

/** What a bare `div` paints, so a starting style records the value it replaces. */
const BARE_WRAPPER = {
  "display": "block",
  "flex-direction": "row",
  "flex-wrap": "nowrap",
  "align-items": "normal",
  "row-gap": "normal",
  "column-gap": "normal",
  "flex-grow": "0",
} as const satisfies Record<string, string>;

/** Side by side when each element starts at or after the previous one's right edge, as a row of inline items or flex items does. */
function sideBySide(elements: readonly HTMLElement[]): boolean {
  const boxes = elements.map((element) => element.getBoundingClientRect());
  return boxes.length > 1 && boxes.every((box, index) => index === 0 || box.left >= boxes[index - 1]!.right - 1);
}

/**
 * Every wrapper starts as flex, so its gap and alignment can be edited straight away. A flex parent's flow carries
 * into it; otherwise it runs the way the elements already sit, a row when they are side by side and a column when
 * they stack, and inline elements stay on their line. A grid gives the wrapper one cell, which no starting style can
 * undo.
 */
export function wrapperLayoutStyles(parent: HTMLElement, elements: readonly HTMLElement[]): WrapperDeclaration[] {
  const view = parent.ownerDocument.defaultView;
  if (!view) return [];
  const parentStyle = view.getComputedStyle(parent);
  const declarations: WrapperDeclaration[] = [];
  const add = (property: keyof typeof BARE_WRAPPER, value: string): void => {
    const bare = BARE_WRAPPER[property];
    if (value && value !== bare) declarations.push({ property, value, oldRawValue: bare });
  };
  if (parentStyle.display === "flex" || parentStyle.display === "inline-flex") {
    add("display", "flex");
    add("flex-direction", parentStyle.flexDirection);
    add("flex-wrap", parentStyle.flexWrap);
    add("align-items", parentStyle.alignItems);
    if (elements.length > 1) {
      add("row-gap", parentStyle.rowGap);
      add("column-gap", parentStyle.columnGap);
    }
    if (elements.some((element) => Number.parseFloat(view.getComputedStyle(element).flexGrow) > 0)) add("flex-grow", "1");
    return declarations;
  }
  const inline = elements.every((element) => view.getComputedStyle(element).display.startsWith("inline"));
  declarations.push({ property: "display", value: inline ? "inline-flex" : "flex", oldRawValue: BARE_WRAPPER.display });
  add("flex-direction", sideBySide(elements) ? "row" : "column");
  return declarations;
}

/** Why these elements can't be wrapped, or null when they can; checked before anything is committed, so the control can say so up front. */
export function wrapRejection(elements: readonly HTMLElement[]): string | null {
  if (elements.some((element) => isPageTarget(element))) return "Can't wrap the page";
  const legality = getStructuralWrapLegality(elements);
  if (!legality.valid) return WRAP_PROBLEMS[legality.problem];
  const { parent, elements: ordered } = legality;
  if (ordered.some((element) => !element.getAttribute("data-cid"))) {
    return `Can't wrap ${ordered.length === 1 ? "this element" : "these elements"}: it isn't traced to your source`;
  }
  if (isPageTarget(parent)) return "A wrapper can't go directly inside the page";
  if (!parent.getAttribute("data-cid")) return "Can't wrap here: the parent isn't traced to your source";
  if (wrapsPartOfList(parent, ordered)) return "Select every item of this list to wrap them together";
  return null;
}

/** Puts the elements in one new wrapper that starts with their parent's layout, or says why it can't. */
export function wrapElements(elements: readonly HTMLElement[]): WrapAttempt {
  const rejection = wrapRejection(elements);
  if (rejection) return rejectWrap(rejection);
  const legality = getStructuralWrapLegality(elements);
  if (!legality.valid) return rejectWrap(WRAP_PROBLEMS[legality.problem]);
  const { parent, elements: ordered } = legality;
  const change = createStructuralWrap(ordered, { styles: wrapperLayoutStyles(parent, ordered) });
  return change
    ? { change, rejection: null }
    : rejectWrap("Can't wrap these elements: they can't be told apart from identical ones");
}

/**
 * Tags that only arrange what they hold. Anything else gives its contents meaning or behaviour (a link, a list, a
 * form, a table row), so removing it would change more than layout.
 */
const LAYOUT_CONTAINER_TAGS = new Set(["div", "span", "section", "article", "aside", "header", "footer", "main", "nav", "hgroup"]);

const UNWRAP_PROBLEMS = {
  "detached": "Can't remove this element: it's no longer on the page",
  "illegal-parent": "Can't remove an element that sits directly in the page",
  "empty": "There's nothing inside to keep, so delete it instead",
  "contents-cannot-move": "What's inside can't go directly in its parent",
} satisfies Record<StructuralUnwrapProblem, string>;

/** Why this element can't be removed with its contents kept, or null when it can. */
export function unwrapRejection(element: HTMLElement): string | null {
  if (isPageTarget(element)) return "Can't remove the page";
  const tag = element.localName;
  if (!LAYOUT_CONTAINER_TAGS.has(tag)) return `Only layout containers can be removed, not a <${tag}>`;
  const legality = getStructuralUnwrapLegality(element);
  if (!legality.valid) return UNWRAP_PROBLEMS[legality.problem];
  const { parent } = legality;
  if (!element.getAttribute("data-cid")) return "Can't remove this element: it isn't traced to your source";
  if (isPageTarget(parent) || !parent.getAttribute("data-cid")) return "Can't remove this element: its parent isn't traced to your source";
  // A component's root is written in its definition, so removing it would change every use of the component.
  const component = inspectRootInvocations(element)?.at(-1)?.componentName;
  if (component) return `It's the root of <${component}>, so removing it would change every <${component}>`;
  if (wrapsPartOfList(parent, [element])) return "It's one of a list rendered from one place, so removing it would change every item";
  return null;
}

export interface UnwrapAttempt {
  change: StructuralUnwrap | null;
  rejection: DropRejection | null;
}

/** Removes the element and keeps what it holds in its place, or says why it can't. */
export function unwrapElement(element: HTMLElement): UnwrapAttempt {
  const rejection = unwrapRejection(element);
  if (rejection) return { change: null, rejection: { message: rejection } };
  const change = createStructuralUnwrap(element);
  return change
    ? { change, rejection: null }
    : { change: null, rejection: { message: "Can't remove this element: it can't be told apart from identical ones" } };
}
