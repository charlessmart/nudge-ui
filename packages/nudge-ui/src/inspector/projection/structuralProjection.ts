import type { FrameProjection } from "../canvas/projection.ts";
import {
  commitDraftContents,
  commitStructuralChange,
  getActiveDraftChanges,
  getDraftChanges,
  revertStructuralChange as revertDraftStructuralChange,
  subscribeActiveDraftChanges,
} from "../drafts/store.ts";
import {
  captureRenderedInstance,
  captureStructuralTarget,
  matchesRenderedInstanceEvidence,
  resolveRenderedInstance,
} from "./renderedInstance.ts";
import type { RenderedInstanceRef } from "../changes/editModel.ts";
import { isElementChange } from "../changes/types.ts";
import { isStructuralProjectionReport } from "./structuralProjectionBoundary.ts";
import { childrenSlotInvocation, sourceSlotInvocation } from "./childrenSlot.ts";
import type {
  StructuralChange,
  StructuralDelete,
  StructuralMove,
  StructuralProjectionReason,
  StructuralProjectionReport,
  StructuralProjectionStatus,
  StructuralUnwrap,
  StructuralWrap,
  WrappedElement,
} from "../changes/structuralTypes.ts";
import {
  isWrapperElement,
  isWrapperSource,
  withoutWraps,
  WRAPPER_CID,
  wrapperSource,
  wrapperStyleRecord,
  type WrapperDeclaration,
} from "../changes/wrapperIdentity.ts";
import { inspectRootInvocations } from "../componentSemantics/adapterRegistry.ts";
import { parseDataSrc } from "../selection/resolveSelection.ts";
import { sourceSiteSelector } from "../selection/sourceSite.ts";
import { isRuntimeGeneratedSource } from "../runtime/staticHtmlRuntimeIdentity.ts";
import {
  DELETE_PREVIEW_ATTR,
  type DeletePreview,
  hideForDelete,
  isDeletePreview,
  isStillHidden,
  revealDeleted,
  shownElementFrom,
} from "./deletePreview.ts";

export {
  isStructuralChange,
  isStructuralDelete,
  isStructuralMove,
  isStructuralProjectionReport,
  isStructuralUnwrap,
  isStructuralWrap,
} from "./structuralProjectionBoundary.ts";

/** Canonical intent carries no DOM node, placeholder, or renderer-local identity; each document keeps its own preview artefacts. */
export type {
  StructuralChange,
  StructuralDelete,
  StructuralMove,
  StructuralProjectionReason,
  StructuralProjectionReport,
  StructuralProjectionStatus,
  StructuralUnwrap,
  StructuralWrap,
  WrappedElement,
} from "../changes/structuralTypes.ts";

const VOID_PARENT_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);
const PHRASING_PARENT_TAGS = new Set([
  "a", "abbr", "b", "button", "cite", "code", "em", "label", "mark", "p", "small", "span", "strong", "time",
]);
const PHRASING_CHILD_TAGS = new Set([
  "a", "abbr", "b", "br", "button", "cite", "code", "em", "img", "input", "label", "mark", "small", "span", "strong", "time",
]);
const STRUCTURALLY_CONSTRAINED_PARENT_TAGS = new Set([
  "colgroup", "optgroup", "option", "select", "table", "tbody", "td", "tfoot", "th", "thead", "tr",
]);

function isPhrasingElement(element: HTMLElement): boolean {
  return PHRASING_CHILD_TAGS.has(element.tagName.toLowerCase());
}

export function canContainElement(parent: HTMLElement, child: HTMLElement): boolean {
  const parentTag = parent.tagName.toLowerCase();
  if (VOID_PARENT_TAGS.has(parentTag)
    || STRUCTURALLY_CONSTRAINED_PARENT_TAGS.has(parentTag)
    || parent === child
    || child.contains(parent)) return false;
  return !PHRASING_PARENT_TAGS.has(parentTag) || isPhrasingElement(child);
}

export type StructuralMoveLegality =
  | { valid: true; sourceParent: HTMLElement; destinationParent: HTMLElement; before: HTMLElement | null }
  | { valid: false; reason: StructuralProjectionReason };

/** Returned elements are document-local and must never be stored in canonical intent. */
export function getStructuralMoveLegality(
  element: HTMLElement,
  destination: { parent: HTMLElement; before: Node | null },
): StructuralMoveLegality {
  if (!element.isConnected) return { valid: false, reason: "target" };
  const sourceParent = element.parentElement;
  if (!sourceParent || !sourceParent.isConnected) return { valid: false, reason: "source-parent" };
  if (destination.parent.ownerDocument !== element.ownerDocument || !destination.parent.isConnected) {
    return { valid: false, reason: "destination-parent" };
  }

  let before: HTMLElement | null = null;
  if (destination.before !== null) {
    if (destination.before.nodeType !== 1
      || destination.before.ownerDocument !== element.ownerDocument
      || !destination.before.isConnected) {
      return { valid: false, reason: "anchor" };
    }
    // SAFETY: nodeType === 1 was checked above, so this is an HTMLElement in the destination document.
    before = destination.before as HTMLElement;
    if (before.parentElement !== destination.parent) return { valid: false, reason: "anchor" };
  }

  if (destination.parent === element || element.contains(destination.parent)) {
    return { valid: false, reason: "illegal-destination" };
  }
  const display = destination.parent.ownerDocument.defaultView?.getComputedStyle(destination.parent).display;
  if (display === "inline" || !canContainElement(destination.parent, element)) {
    return { valid: false, reason: "illegal-destination" };
  }
  if (before === element) return { valid: false, reason: "anchor" };

  const next = shownElementFrom(element.nextElementSibling);
  if (sourceParent === destination.parent && (before === next || (before === null && next === null))) {
    return { valid: false, reason: "illegal-destination" };
  }

  return {
    valid: true,
    sourceParent,
    destinationParent: destination.parent,
    before,
  };
}

/** Why a set of elements cannot be wrapped, finer than the projection reason so a gesture can explain it. */
export type StructuralWrapProblem = "empty" | "not-siblings" | "not-adjacent" | "text-between" | "illegal-parent";

export type StructuralWrapLegality =
  | { valid: true; parent: HTMLElement; elements: HTMLElement[] }
  | { valid: false; problem: StructuralWrapProblem; reason: StructuralProjectionReason };

function illegalWrap(problem: StructuralWrapProblem, reason: StructuralProjectionReason): StructuralWrapLegality {
  return { valid: false, problem, reason };
}

/**
 * Only element siblings that sit next to each other can share one wrapper, and only where a `div` may go. Text
 * between them would end up after the wrapper, so it is refused rather than reordered.
 * Returned elements are in document order and document-local; they never enter canonical intent.
 */
export function getStructuralWrapLegality(elements: readonly HTMLElement[]): StructuralWrapLegality {
  const unique = [...new Set(elements)];
  const first = unique[0];
  if (!first) return illegalWrap("empty", "target");
  const parent = first.parentElement;
  if (unique.some((element) => !element.isConnected) || !parent || !parent.isConnected) return illegalWrap("not-siblings", "target");
  if (unique.some((element) => element.parentElement !== parent)) return illegalWrap("not-siblings", "target");
  const doc = parent.ownerDocument;
  if (parent === doc.documentElement) return illegalWrap("illegal-parent", "source-parent");

  const children = Array.from(parent.children).filter((child) => !isDeletePreview(child));
  const ordered = unique.sort((left, right) => children.indexOf(left) - children.indexOf(right));
  const start = children.indexOf(ordered[0]!);
  if (ordered.some((element, index) => children[start + index] !== element)) return illegalWrap("not-adjacent", "target");
  const last = ordered.at(-1)!;
  for (let node = ordered[0]!.nextSibling; node && node !== last; node = node.nextSibling) {
    if (node.nodeType === 3 && node.nodeValue?.trim()) return illegalWrap("text-between", "target");
  }

  const display = doc.defaultView?.getComputedStyle(parent).display;
  if (display === "inline" || !canContainElement(parent, doc.createElement("div"))) {
    return illegalWrap("illegal-parent", "illegal-destination");
  }
  return { valid: true, parent, elements: ordered };
}

/** Why an element can't be taken away with its contents kept, finer than the projection reason so a gesture can explain it. */
export type StructuralUnwrapProblem = "detached" | "illegal-parent" | "empty" | "contents-cannot-move";

export type StructuralUnwrapLegality =
  | { valid: true; parent: HTMLElement; children: HTMLElement[] }
  | { valid: false; problem: StructuralUnwrapProblem; reason: StructuralProjectionReason };

function illegalUnwrap(problem: StructuralUnwrapProblem, reason: StructuralProjectionReason): StructuralUnwrapLegality {
  return { valid: false, problem, reason };
}

/** The element children an unwrap moves into the parent, leaving out hidden ones and the inspector's own nodes. */
function unwrapContents(element: HTMLElement): HTMLElement[] {
  return Array.from(element.querySelectorAll<HTMLElement>(`:scope > :not([${INSPECTOR_NODE_ATTR}])`))
    .filter((child) => !isDeletePreview(child));
}

/** The page's DOM must be able to hold the contents where the element was; whether source can express it is the gesture's concern. */
export function getStructuralUnwrapLegality(element: HTMLElement): StructuralUnwrapLegality {
  const parent = element.parentElement;
  if (!element.isConnected || !parent || isDeletePreview(element)) return illegalUnwrap("detached", "target");
  if (parent === element.ownerDocument.documentElement) return illegalUnwrap("illegal-parent", "source-parent");
  const children = unwrapContents(element);
  if (children.length === 0) return illegalUnwrap("empty", "target");
  const display = element.ownerDocument.defaultView?.getComputedStyle(parent).display;
  if (children.some((child) => !canContainElement(parent, child)) || (display === "inline" && children.some((child) => !isPhrasingElement(child)))) {
    return illegalUnwrap("contents-cannot-move", "illegal-destination");
  }
  return { valid: true, parent, children };
}

export interface StructuralChangeDiagnostic extends StructuralProjectionReport {
  document: "Inspect" | `Canvas ${string}`;
}

interface AppliedDelete {
  kind: "delete";
  status: StructuralProjectionStatus;
  preview: DeletePreview;
  reason?: StructuralProjectionReason;
}

interface AppliedMove {
  kind: "move";
  status: StructuralProjectionStatus;
  element: HTMLElement;
  target: RenderedInstanceRef;
  fromParent: HTMLElement;
  fromBefore: Node | null;
  expectedParent: HTMLElement;
  expectedBefore: HTMLElement | null;
  reason?: StructuralProjectionReason;
}

interface UnresolvedStructuralChange {
  kind: "unresolved";
  status: "missing" | "ambiguous";
  reason: StructuralProjectionReason;
}

interface AppliedWrap {
  kind: "wrap";
  status: StructuralProjectionStatus;
  wrapper: HTMLElement;
  parent: HTMLElement;
  elements: HTMLElement[];
  /** Each element's next sibling before the wrap, so dissolving the wrapper restores text nodes between them. */
  nextSiblings: (Node | null)[];
  expectedParent: HTMLElement;
  expectedChildren: Element[];
  reason?: StructuralProjectionReason;
}

interface AppliedUnwrap {
  kind: "unwrap";
  status: StructuralProjectionStatus;
  /** The removed element, hidden in place as a delete is, so the page's framework still finds every node it rendered. */
  preview: DeletePreview;
  parent: HTMLElement;
  /** Every node it held, text included, in order; they sit just before it while the preview is applied. */
  nodes: Node[];
  expectedChildren: HTMLElement[];
  reason?: StructuralProjectionReason;
}

type AppliedStructuralChange = AppliedDelete | AppliedMove | AppliedWrap | AppliedUnwrap | UnresolvedStructuralChange;

interface DocumentProjectionState {
  applied: Map<string, AppliedStructuralChange>;
  /** Application order is required to reconstruct the source baseline safely. */
  appliedOrder: string[];
  snapshot: StructuralChange[];
  snapshotKey: string | null;
  observer: MutationObserver | null;
  /** Watches hidden elements for a page that rewrites their inline style or attributes. */
  hiddenObserver: MutationObserver | null;
  validationQueued: boolean;
  /**
   * Wrappers the last replay dissolved, by wrap id. Replaying puts the same node back, so a selected or hovered wrapper
   * stays connected when another structural change, or a page re-render, rebuilds the preview.
   */
  dissolvedWrappers: Map<string, HTMLElement>;
}

interface CanvasReports {
  draftId: string;
  draftRevision: number;
  revision: number;
  reports: StructuralProjectionReport[];
}

let nextStructuralId = 1;
const documentStates = new Map<Document, DocumentProjectionState>();
let reportsByDocument = new WeakMap<Document, StructuralProjectionReport[]>();
const reportsByCanvasCard = new Map<string, CanvasReports>();
const diagnosticListeners = new Set<() => void>();
let diagnosticRevision = 0;

function notifyDiagnostics(): void {
  diagnosticRevision += 1;
  for (const listener of diagnosticListeners) listener();
}

function structuralId(): string {
  return `structural-${crypto.randomUUID?.() ?? nextStructuralId++}`;
}

function documentRoute(doc: Document): string | undefined {
  if (!doc.location) return undefined;
  try {
    const url = new URL(doc.location.href);
    url.hash = "";
    return url.href;
  } catch {
    return undefined;
  }
}

/** JSON-safe projection of history state; values JSON cannot hold become strings so the key stays stable. */
type StableStateValue = null | boolean | number | string | StableStateValue[] | { [key: string]: StableStateValue };

function stableStateValue(value: unknown, seen = new WeakSet<object>()): StableStateValue {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value !== "object") return String(value);
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((entry) => stableStateValue(entry, seen));
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, stableStateValue(entry, seen)]),
  );
}

function textWithoutExcluded(element: HTMLElement, excluded?: HTMLElement): string | null {
  let text = "";
  const visit = (node: Node): void => {
    if (node === excluded || isDeletePreview(node)) return;
    if (node.nodeType === node.TEXT_NODE) {
      text += node.nodeValue ?? "";
      return;
    }
    node.childNodes.forEach(visit);
  };
  visit(element);
  return text.replace(/\s+/g, " ").trim().slice(0, 120) || null;
}

function renderedInstanceState(doc: Document, excluded?: HTMLElement): unknown[] | undefined {
  try {
    return Array.from(doc.querySelectorAll<HTMLElement>("[data-cid][data-src]"))
      // A wrapper is the preview's own element; the agent's version carries different tags.
      .filter((element) => element !== excluded && !excluded?.contains(element) && !isWrapperElement(element)
        && !element.closest(`[${DELETE_PREVIEW_ATTR}]`))
      .map((element) => ({
        tag: element.tagName.toLowerCase(),
        cid: element.getAttribute("data-cid"),
        src: element.getAttribute("data-src"),
        props: element.getAttribute("data-cprops"),
        text: textWithoutExcluded(element, excluded),
        ariaLabel: element.getAttribute("aria-label"),
      }));
  } catch {
    return undefined;
  }
}

/** Returns bounded view state used to verify a delete in the same rendered view. */
export function documentStateKey(doc: Document, excluded?: HTMLElement): string | undefined {
  const view = doc.defaultView;
  if (!view || !doc.location) return undefined;
  try {
    const url = new URL(doc.location.href);
    const rendered = renderedInstanceState(doc, excluded);
    if (!rendered) return undefined;
    const state = JSON.stringify({
      hash: url.hash,
      history: stableStateValue(view.history.state),
      rendered,
    });
    return state.length <= 4096 ? state : undefined;
  } catch {
    return undefined;
  }
}

function cloneSnapshot(snapshot: readonly StructuralChange[]): StructuralChange[] {
  // Shallow clone is enough: no operation mutates a change or its nested references.
  return [...snapshot];
}

/** The Draft store already re-projected the host; this covers every other known document. */
function projectStructuralChanges(): void {
  const changes = getStructuralChanges();
  for (const doc of documentStates.keys()) applyStructuralProjection(doc, changes);
}

export function createStructuralDelete(element: HTMLElement, id = structuralId()): StructuralDelete | null {
  const target = captureStructuralTarget(element);
  if (!target) return null;
  const route = documentRoute(element.ownerDocument);
  const state = documentStateKey(element.ownerDocument, element);
  const change: StructuralDelete = {
    id,
    kind: "delete",
    target,
    ...(route ? { route } : {}),
    ...(state ? { state } : {}),
  };
  if (!commitStructuralChange(change)) return null;
  projectStructuralChanges();
  return change;
}

/** Children ordered by distance from `index`, so slot inference prefers the neighbours of a position. */
function nearestFirst(children: readonly Element[], index: number): Element[] {
  return children
    .map((child, position) => ({ child, distance: Math.abs(position - index) }))
    .sort((left, right) => left.distance - right.distance)
    .map(({ child }) => child);
}

/** Local DOM positions are never a fallback: a missed preview beats moving the wrong item. */
export function createStructuralMove(
  element: HTMLElement,
  destination: { parent: HTMLElement; before: Node | null },
  id = structuralId(),
): StructuralMove | null {
  const legality = getStructuralMoveLegality(element, destination);
  if (!legality.valid) return null;
  const { sourceParent: sourceParentElement, destinationParent } = legality;
  // A hidden element is already gone from the agent's point of view, so it is never the anchor.
  // SAFETY: the next element sibling of an HTMLElement anchor in an HTML parent is an HTMLElement.
  const beforeElement = shownElementFrom(legality.before) as HTMLElement | null;

  const target = captureRenderedInstance(element);
  const sourceParent = captureRenderedInstance(sourceParentElement);
  const parent = captureRenderedInstance(destinationParent);
  const before = beforeElement ? captureRenderedInstance(beforeElement) : null;
  if (!target || !sourceParent || !parent || (beforeElement && !before)) return null;
  const sourceChildren = Array.from(sourceParentElement.children).filter((child) => !isDeletePreview(child));
  const destinationChildren = Array.from(destinationParent.children).filter((child) => !isDeletePreview(child));
  const fromIndex = sourceChildren.indexOf(element);
  const beforeIndex = beforeElement ? destinationChildren.indexOf(beforeElement) : destinationChildren.length;
  if (fromIndex < 0 || beforeIndex < 0) return null;
  const sameParent = sourceParentElement === destinationParent;
  const sourceChildrenOf = sourceSlotInvocation(sourceParentElement, element);
  const destinationChildrenOf = childrenSlotInvocation(
    destinationParent,
    nearestFirst(destinationChildren, beforeIndex).filter((child) => child !== element),
  );
  const change: StructuralMove = {
    id,
    kind: "move",
    target,
    source: { parent: sourceParent, ...(sourceChildrenOf ? { childrenOf: sourceChildrenOf } : {}) },
    destination: { parent, before, ...(destinationChildrenOf ? { childrenOf: destinationChildrenOf } : {}) },
    presentation: {
      sourceParentTag: sourceParentElement.tagName.toLowerCase(),
      destinationParentTag: destinationParent.tagName.toLowerCase(),
      fromIndex,
      toIndex: beforeElement
        ? beforeIndex - (sameParent && fromIndex < beforeIndex ? 1 : 0)
        : destinationChildren.length - (sameParent ? 1 : 0),
    },
  };
  if (!commitStructuralChange(change)) return null;
  projectStructuralChanges();
  return change;
}

function resolvesTo(element: HTMLElement, ref: RenderedInstanceRef): boolean {
  const resolved = resolveRenderedInstance(element.ownerDocument, ref);
  return resolved.status === "resolved" && resolved.element === element;
}

function authoredFile(src: string | null | undefined): string | null {
  if (!src || isRuntimeGeneratedSource(src) || isWrapperSource(src)) return null;
  return parseDataSrc(src)?.file ?? null;
}

/**
 * Where an element is written in the JSX the wrapper goes into. A component's root is tagged at the component's
 * definition, so the outermost invocation it is the root of says where the parent's JSX places it.
 */
function wrappedElement(element: HTMLElement, target: RenderedInstanceRef, contextFile: string | null): WrappedElement {
  const own = element.getAttribute("data-src");
  const ownSite = authoredFile(own) ? own! : null;
  const outermostFirst = [...inspectRootInvocations(element) ?? []]
    .reverse()
    .filter((invocation) => parseDataSrc(invocation.callsiteId) !== null);
  const invocation = outermostFirst.find(({ callsiteId }) => parseDataSrc(callsiteId)!.file === contextFile)
    ?? (ownSite && authoredFile(ownSite) === contextFile ? null : outermostFirst[0]);
  if (invocation) return { target, name: invocation.componentName, site: invocation.callsiteId };
  return { target, name: element.localName, ...(ownSite ? { site: ownSite } : {}) };
}

export interface StructuralWrapOptions {
  id?: string;
  /** Styles the wrapper starts with, committed with the wrap as one undoable edit. */
  styles?: readonly WrapperDeclaration[];
}

/** Every element and the parent must resolve to exactly themselves; a missed preview beats wrapping the wrong items. */
export function createStructuralWrap(
  elements: readonly HTMLElement[],
  { id = structuralId(), styles = [] }: StructuralWrapOptions = {},
): StructuralWrap | null {
  const legality = getStructuralWrapLegality(elements);
  if (!legality.valid) return null;
  const { parent, elements: ordered } = legality;
  const parentRef = captureStructuralTarget(parent);
  if (!parentRef || !resolvesTo(parent, parentRef)) return null;
  const childrenOf = childrenSlotInvocation(parent, ordered);
  const contextFile = authoredFile(childrenOf?.callsiteId ?? parent.getAttribute("data-src"));
  const targets: WrappedElement[] = [];
  for (const element of ordered) {
    const target = captureStructuralTarget(element);
    if (!target || !resolvesTo(element, target)) return null;
    targets.push(wrappedElement(element, target, contextFile));
  }
  const change: StructuralWrap = {
    id,
    kind: "wrap",
    targets,
    parent: parentRef,
    parentTag: parent.localName,
    ...(childrenOf ? { childrenOf } : {}),
  };
  const current = getActiveDraftChanges();
  const committed = styles.length === 0
    ? commitStructuralChange(change)
    : commitDraftContents(
      [...current.changes, ...styles.map((declaration) => wrapperStyleRecord(id, declaration))],
      [...current.structuralChanges, change],
    );
  if (!committed) return null;
  projectStructuralChanges();
  return change;
}

/** A style edit addresses an element by its source-site selector plus any interaction state. */
function styleEditAddressesElement(
  change: ReturnType<typeof getActiveDraftChanges>["changes"][number],
  cid: string,
  src: string,
): boolean {
  if (!isElementChange(change) || change.cid !== cid) return false;
  const base = sourceSiteSelector(cid, src);
  if (!base) return false;
  const state = change.state && change.state !== "base" ? `:${change.state}` : "";
  return change.selector === `${base}${state}`;
}

/** The element, its parent and every element it holds must resolve to exactly themselves. */
export function createStructuralUnwrap(element: HTMLElement, id = structuralId()): StructuralUnwrap | null {
  const legality = getStructuralUnwrapLegality(element);
  if (!legality.valid) return null;
  const { parent, children } = legality;
  const target = captureStructuralTarget(element);
  const parentRef = captureStructuralTarget(parent);
  if (!target || !parentRef || !resolvesTo(element, target) || !resolvesTo(parent, parentRef)) return null;
  const contextFile = authoredFile(element.getAttribute("data-src"));
  const held: WrappedElement[] = [];
  for (const child of children) {
    const ref = captureStructuralTarget(child);
    if (!ref || !resolvesTo(child, ref)) return null;
    held.push(wrappedElement(child, ref, contextFile));
  }
  const change: StructuralUnwrap = {
    id,
    kind: "unwrap",
    target,
    targetTag: element.localName,
    children: held,
    parent: parentRef,
    parentTag: parent.localName,
  };
  // The removed element's own styles go with it, in the same undoable edit as the unwrap.
  const current = getActiveDraftChanges();
  const cid = element.getAttribute("data-cid") ?? "";
  const src = element.getAttribute("data-src") ?? "";
  const changes = current.changes.filter((edit) => !styleEditAddressesElement(edit, cid, src));
  const committed = changes.length === current.changes.length
    ? commitStructuralChange(change)
    : commitDraftContents(changes, [...current.structuralChanges, change]);
  if (!committed) return null;
  projectStructuralChanges();
  return change;
}

export function getStructuralChanges(): readonly StructuralChange[] {
  return getActiveDraftChanges().structuralChanges;
}

export function getStructuralDeletes(): readonly StructuralDelete[] {
  return getStructuralChanges().filter((change): change is StructuralDelete => change.kind === "delete");
}

/** Reverting a wrap also removes what only exists because of it, such as its wrapper's styles or a move into it. */
export function revertStructuralChange(changeId: string): boolean {
  const current = getActiveDraftChanges();
  const wrap = current.structuralChanges.find((change) => change.id === changeId && change.kind === "wrap");
  const changed = wrap
    ? (() => {
      const next = withoutWraps(current, new Set([changeId]));
      return commitDraftContents(next.changes, next.structuralChanges);
    })()
    : revertDraftStructuralChange(changeId);
  if (changed) projectStructuralChanges();
  return changed;
}

/** State changes drive controller-to-renderer projection. Diagnostics do not. */
export function subscribeStructuralChanges(listener: () => void): () => void {
  return subscribeActiveDraftChanges(listener);
}

export function subscribeStructuralDiagnostics(listener: () => void): () => void {
  diagnosticListeners.add(listener);
  return () => diagnosticListeners.delete(listener);
}

export function getStructuralDiagnosticRevision(): number {
  return diagnosticRevision;
}

function getDocumentState(doc: Document): DocumentProjectionState {
  let state = documentStates.get(doc);
  if (state) return state;
  state = {
    applied: new Map(),
    appliedOrder: [],
    dissolvedWrappers: new Map(),
    snapshot: [],
    snapshotKey: null,
    observer: null,
    hiddenObserver: null,
    validationQueued: false,
  };
  documentStates.set(doc, state);
  installDocumentObserver(doc, state);
  return state;
}

function observerFor(doc: Document): typeof MutationObserver | undefined {
  // SAFETY: attaches are read from the document's own realm so cross-origin frames use their own MutationObserver.
  const viewWithObserver = doc.defaultView as ((Window & { MutationObserver?: typeof MutationObserver }) | null | undefined);
  return viewWithObserver?.MutationObserver ?? (typeof MutationObserver !== "undefined" ? MutationObserver : undefined);
}

function installDocumentObserver(doc: Document, state: DocumentProjectionState): void {
  const Observer = observerFor(doc);
  if (!Observer || !doc.documentElement) return;
  // A replay hides its elements again before this runs, so its own writes find nothing revealed.
  state.hiddenObserver = new Observer((records) => {
    const touchedUnwrap = records.some((record) => {
      for (const local of state.applied.values()) {
        if (local.kind === "unwrap" && local.preview.element === record.target) return true;
      }
      return false;
    });
    if (touchedUnwrap || hasRevealedDelete(state)) scheduleValidation(doc, state);
  });
  state.observer = new Observer(() => scheduleValidation(doc, state));
  state.observer.observe(doc.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["data-cid", "data-src", "data-cprops", "aria-label"],
  });
}

/** A delete whose element the page replaced or restyled must be hidden again. */
function hasRevealedDelete(state: DocumentProjectionState): boolean {
  for (const local of state.applied.values()) {
    if (local.kind === "delete" && !isStillHidden(local.preview)) return true;
  }
  return false;
}

/** An unresolved change may resolve now. */
function needsReplay(state: DocumentProjectionState): boolean {
  for (const local of state.applied.values()) {
    if (local.kind === "unresolved") return true;
  }
  return hasRevealedDelete(state);
}

/** Only the hidden elements themselves are watched, so the page's other style writes cost nothing. */
function watchHiddenElements(state: DocumentProjectionState): void {
  const observer = state.hiddenObserver;
  if (!observer) return;
  observer.disconnect();
  for (const local of state.applied.values()) {
    if (local.kind !== "delete" && local.kind !== "unwrap") continue;
    observer.observe(local.preview.element, { attributes: true, attributeFilter: ["style", DELETE_PREVIEW_ATTR] });
  }
}

function scheduleValidation(doc: Document, state: DocumentProjectionState): void {
  if (state.validationQueued || state.applied.size === 0) return;
  state.validationQueued = true;
  queueMicrotask(() => {
    state.validationQueued = false;
    // Retry unresolved records when the tree changes so a late-mounting renderer converges without another controller message.
    if (needsReplay(state)) {
      rebuildForSnapshot(doc, state, state.snapshot, false);
      // The replay is synchronous, so discarding its records only drops the replay's own mutations.
      state.observer?.takeRecords();
      storeReports(doc, reportsForSnapshot(state, state.snapshot));
      return;
    }
    validateAppliedPreview(doc, state);
  });
}

function sameReports(a: readonly StructuralProjectionReport[], b: readonly StructuralProjectionReport[]): boolean {
  return a.length === b.length && a.every((report, index) =>
    report.changeId === b[index]?.changeId
      && report.status === b[index]?.status
      && report.reason === b[index]?.reason);
}

function storeReports(doc: Document, reports: StructuralProjectionReport[]): void {
  const before = reportsByDocument.get(doc) ?? [];
  reportsByDocument.set(doc, reports);
  if (!sameReports(before, reports)) notifyDiagnostics();
}

function reportsForSnapshot(state: DocumentProjectionState, snapshot: readonly StructuralChange[]): StructuralProjectionReport[] {
  return snapshot.map((change) => {
    const local = state.applied.get(change.id);
    const status = local?.status ?? "missing";
    return {
      changeId: change.id,
      status,
      ...(local && "reason" in local && local.reason ? { reason: local.reason } : {}),
    };
  });
}

function restoreWrap(local: AppliedWrap): void {
  if (!local.parent.isConnected) return;
  // Last first, so each element's recorded next sibling is already back in place.
  for (let index = local.elements.length - 1; index >= 0; index -= 1) {
    const element = local.elements[index]!;
    if (element.parentNode !== local.wrapper) continue;
    const next = local.nextSiblings[index] ?? null;
    const anchor = next?.parentNode === local.parent
      ? next
      : local.wrapper.parentNode === local.parent ? local.wrapper : null;
    local.parent.insertBefore(element, anchor);
  }
  local.wrapper.remove();
}

/**
 * An overridden move belongs to the page now, so it is left alone. A wrapper is always the inspector's own element: it
 * is dissolved even when the page changed what is inside it, and an overridden wrap is not applied again. A delete
 * never becomes overridden: when the page replaces its element, the replacement is hidden in turn.
 */
function shouldRestore(local: AppliedStructuralChange): boolean {
  // An unwrap's hidden element is the inspector's doing too, so it is shown again even when the page took over.
  return local.status !== "overridden" || local.kind === "wrap" || local.kind === "unwrap";
}

/** Puts back what the unwrap moved out, where the page has not taken it, and shows the element again. */
function restoreUnwrap(local: AppliedUnwrap): void {
  const { element } = local.preview;
  if (element.isConnected) {
    for (const node of local.nodes) {
      if (node.parentNode === local.parent) element.append(node);
    }
  }
  revealDeleted(local.preview);
}

function restoreApplied(local: AppliedStructuralChange): void {
  if (local.kind === "unresolved") return;
  if (local.kind === "wrap") {
    restoreWrap(local);
    return;
  }
  if (local.kind === "unwrap") {
    restoreUnwrap(local);
    return;
  }
  if (local.kind === "delete") {
    revealDeleted(local.preview);
    return;
  }
  if (!local.element.isConnected || !local.fromParent.isConnected) return;
  const anchor = local.fromBefore?.parentNode === local.fromParent ? local.fromBefore : null;
  local.fromParent.insertBefore(local.element, anchor);
}

function rebuildForSnapshot(
  doc: Document,
  state: DocumentProjectionState,
  snapshot: readonly StructuralChange[],
  schedulePostReplayValidation = true,
): void {
  // React may have changed a projected node before its mutation callback ran; validate before rebuilding.
  validateAppliedPreview(doc, state);

  const activeIds = new Set(snapshot.map((change) => change.id));
  const retainedOverrides = new Map<string, AppliedStructuralChange>();
  for (const [id, local] of state.applied) {
    if (local.status === "overridden" && activeIds.has(id)) retainedOverrides.set(id, local);
  }

  // Undo in reverse order to reconstruct the source baseline; this is what makes reverting an earlier move correct when later moves remain.
  state.dissolvedWrappers = new Map();
  for (const id of [...state.appliedOrder].reverse()) {
    const local = state.applied.get(id);
    if (!local || !shouldRestore(local)) continue;
    restoreApplied(local);
    if (local.kind === "wrap" && activeIds.has(id)) state.dissolvedWrappers.set(id, local.wrapper);
  }
  state.applied = retainedOverrides;
  state.appliedOrder = [];
  state.snapshot = cloneSnapshot(snapshot);
  state.snapshotKey = JSON.stringify(snapshot);

  for (const change of snapshot) {
    const retained = state.applied.get(change.id);
    if (retained?.status === "overridden") continue;
    applyChangeToDocument(doc, state, change);
  }
  state.dissolvedWrappers.clear();

  // Verify the final placement after all later canonical operations replayed, not the transient first insertion.
  for (const local of state.applied.values()) {
    if (local.kind === "move" && local.status === "applied") {
      local.expectedParent = local.element.parentElement ?? local.expectedParent;
      // SAFETY: a move nextElementSibling is an HTMLElement when the move is still applied.
      local.expectedBefore = local.element.nextElementSibling as HTMLElement | null;
    }
    if (local.kind === "wrap" && local.status === "applied") {
      // Later moves may carry the wrapper elsewhere or move elements into and out of it.
      local.expectedParent = local.wrapper.parentElement ?? local.expectedParent;
      local.expectedChildren = Array.from(local.wrapper.children).filter((child) => !child.hasAttribute(INSPECTOR_NODE_ATTR));
    }
  }
  watchHiddenElements(state);
  if (schedulePostReplayValidation) scheduleValidation(doc, state);
}

function storeUnresolved(
  state: DocumentProjectionState,
  changeId: string,
  status: "missing" | "ambiguous",
  reason: StructuralProjectionReason,
): void {
  state.applied.set(changeId, { kind: "unresolved", status, reason });
}

/** Marks nodes the inspector itself puts in the page, such as a drag's drop slot. */
const INSPECTOR_NODE_ATTR = "data-nudge-ui";

function createWrapperElement(doc: Document, wrapId: string): HTMLElement {
  const wrapper = doc.createElement("div");
  wrapper.setAttribute("data-cid", WRAPPER_CID);
  wrapper.setAttribute("data-src", wrapperSource(wrapId));
  return wrapper;
}

function takeDissolvedWrapper(doc: Document, state: DocumentProjectionState, wrapId: string): HTMLElement | null {
  const wrapper = state.dissolvedWrappers.get(wrapId);
  state.dissolvedWrappers.delete(wrapId);
  // A dissolved wrapper is empty and detached; anything else means the page took it over.
  return wrapper && !wrapper.isConnected && wrapper.ownerDocument === doc && wrapper.childElementCount === 0 ? wrapper : null;
}

function applyWrapToDocument(doc: Document, state: DocumentProjectionState, change: StructuralWrap): void {
  const parent = resolveRenderedInstance(doc, change.parent);
  if (parent.status !== "resolved") {
    storeUnresolved(state, change.id, parent.status, "source-parent");
    return;
  }
  const elements: HTMLElement[] = [];
  for (const { target } of change.targets) {
    const resolved = resolveRenderedInstance(doc, target);
    if (resolved.status !== "resolved") {
      storeUnresolved(state, change.id, resolved.status, "target");
      return;
    }
    elements.push(resolved.element);
  }
  const legality = getStructuralWrapLegality(elements);
  if (!legality.valid) {
    storeUnresolved(state, change.id, "missing", legality.reason);
    return;
  }
  if (legality.parent !== parent.element) {
    storeUnresolved(state, change.id, "missing", "source-parent");
    return;
  }
  const wrapper = takeDissolvedWrapper(doc, state, change.id) ?? createWrapperElement(doc, change.id);
  const nextSiblings = legality.elements.map((element) => element.nextSibling);
  legality.parent.insertBefore(wrapper, legality.elements[0]!);
  wrapper.append(...legality.elements);
  state.applied.set(change.id, {
    kind: "wrap",
    status: "applied",
    wrapper,
    parent: legality.parent,
    elements: legality.elements,
    nextSiblings,
    expectedParent: legality.parent,
    expectedChildren: [...legality.elements],
  });
  state.appliedOrder.push(change.id);
}

function applyUnwrapToDocument(doc: Document, state: DocumentProjectionState, change: StructuralUnwrap): void {
  const target = resolveRenderedInstance(doc, change.target);
  if (target.status !== "resolved") {
    storeUnresolved(state, change.id, target.status, "target");
    return;
  }
  const parent = resolveRenderedInstance(doc, change.parent);
  if (parent.status !== "resolved") {
    storeUnresolved(state, change.id, parent.status, "source-parent");
    return;
  }
  const legality = getStructuralUnwrapLegality(target.element);
  if (!legality.valid) {
    storeUnresolved(state, change.id, "missing", legality.reason);
    return;
  }
  if (legality.parent !== parent.element) {
    storeUnresolved(state, change.id, "missing", "source-parent");
    return;
  }
  const nodes = Array.from(target.element.childNodes);
  for (const node of nodes) legality.parent.insertBefore(node, target.element);
  state.applied.set(change.id, {
    kind: "unwrap",
    status: "applied",
    preview: hideForDelete(target.element, change.id),
    parent: legality.parent,
    nodes,
    expectedChildren: legality.children,
  });
  state.appliedOrder.push(change.id);
}

function applyChangeToDocument(doc: Document, state: DocumentProjectionState, change: StructuralChange): void {
  if (change.kind === "wrap") {
    applyWrapToDocument(doc, state, change);
    return;
  }
  if (change.kind === "unwrap") {
    applyUnwrapToDocument(doc, state, change);
    return;
  }
  const target = resolveRenderedInstance(doc, change.target);
  if (target.status !== "resolved") {
    storeUnresolved(state, change.id, target.status, "target");
    return;
  }

  if (change.kind === "delete") {
    state.applied.set(change.id, { kind: "delete", status: "applied", preview: hideForDelete(target.element, change.id) });
    state.appliedOrder.push(change.id);
    return;
  }

  const sourceParent = resolveRenderedInstance(doc, change.source.parent);
  if (sourceParent.status !== "resolved") {
    storeUnresolved(state, change.id, sourceParent.status, "source-parent");
    return;
  }
  const parent = resolveRenderedInstance(doc, change.destination.parent);
  if (parent.status !== "resolved") {
    storeUnresolved(state, change.id, parent.status, "destination-parent");
    return;
  }
  const before = change.destination.before ? resolveRenderedInstance(doc, change.destination.before) : null;
  if (before && before.status !== "resolved") {
    storeUnresolved(state, change.id, before.status, "anchor");
    return;
  }
  if (target.element.parentElement !== sourceParent.element) {
    storeUnresolved(state, change.id, "missing", "source-parent");
    return;
  }
  const legality = getStructuralMoveLegality(target.element, {
    parent: parent.element,
    before: before?.element ?? null,
  });
  if (!legality.valid) {
    storeUnresolved(state, change.id, "missing", legality.reason);
    return;
  }
  const fromParent = legality.sourceParent;
  const fromBefore = target.element.nextSibling;
  legality.destinationParent.insertBefore(target.element, legality.before);
  state.applied.set(change.id, {
    kind: "move",
    status: "applied",
    element: target.element,
    target: change.target,
    fromParent,
    fromBefore,
    expectedParent: legality.destinationParent,
    // SAFETY: target.element was inserted into an HTMLElement, so its nextElementSibling is an HTMLElement when present.
    expectedBefore: target.element.nextElementSibling as HTMLElement | null,
  });
  state.appliedOrder.push(change.id);
}

function validationStatus(local: AppliedStructuralChange): StructuralProjectionStatus {
  if (local.kind === "unresolved") return local.status;
  if (local.status === "overridden") return "overridden";
  // A delete the page undid is replayed, not given up: see `needsReplay`.
  if (local.kind === "delete") return local.status;
  if (local.kind === "unwrap") {
    const { element } = local.preview;
    return isStillHidden(local.preview)
      && element.parentElement === local.parent
      && element.childElementCount === 0
      && local.expectedChildren.every((child) => child.parentElement === local.parent)
      ? "applied"
      : "overridden";
  }
  if (local.kind === "wrap") {
    // A drag's drop slot is the inspector's own node, not a change to what the wrapper holds.
    const children = Array.from(local.wrapper.children).filter((child) => !child.hasAttribute(INSPECTOR_NODE_ATTR));
    return local.wrapper.isConnected
      && local.wrapper.parentElement === local.expectedParent
      && children.length === local.expectedChildren.length
      && children.every((child, index) => child === local.expectedChildren[index])
      ? "applied"
      : "overridden";
  }
  return local.element.isConnected
    && local.element.parentElement === local.expectedParent
    && local.element.nextElementSibling === local.expectedBefore
    && matchesRenderedInstanceEvidence(local.element, local.target)
    ? "applied"
    : "overridden";
}

function validateAppliedPreview(doc: Document, state: DocumentProjectionState): void {
  let changed = false;
  for (const local of state.applied.values()) {
    const status = validationStatus(local);
    if (status !== local.status) {
      local.status = status;
      if (status === "overridden") local.reason = "react-override";
      changed = true;
    }
  }
  if (!changed) return;
  storeReports(doc, reportsForSnapshot(state, state.snapshot));
}

/** Physical nodes stay document-local; an unchanged snapshot never reapplies an overridden preview. */
export function applyStructuralProjection(
  doc: Document,
  snapshot: readonly StructuralChange[],
): StructuralProjectionReport[] {
  const state = getDocumentState(doc);
  const key = JSON.stringify(snapshot);
  if (state.snapshotKey !== key) rebuildForSnapshot(doc, state, snapshot);
  const reports = reportsForSnapshot(state, snapshot);
  storeReports(doc, reports);
  return reports;
}

/** Compatibility entry point for delete-only callers. */
export function applyStructuralDeleteProjection(
  doc: Document,
  snapshot: readonly StructuralDelete[],
): StructuralProjectionReport[] {
  return applyStructuralProjection(doc, snapshot);
}

export function getStructuralProjectionReports(doc: Document): readonly StructuralProjectionReport[] {
  return reportsByDocument.get(doc) ?? [];
}

/** Frames report document-local outcomes; the controller filters them against its canonical change set. */
export function recordCanvasStructuralProjectionReports(
  cardId: string,
  revision: number,
  reports: readonly StructuralProjectionReport[],
  projection?: FrameProjection,
): void {
  if (!Number.isSafeInteger(revision) || revision < 0 || !reports.every(isStructuralProjectionReport)) return;
  const expected = projection ? new Set(projection.structuralChanges.map((record) => record.id)) : new Set(getStructuralChanges().map((change) => change.id));
  if (reports.length !== expected.size || new Set(reports.map((report) => report.changeId)).size !== reports.length
    || reports.some((report) => !expected.has(report.changeId))) return;
  const existing = reportsByCanvasCard.get(cardId);
  if (existing && revision < existing.revision) return;
  const next = reports.map((report) => ({ ...report }));
  if (existing && existing.revision === revision && sameReports(existing.reports, next)) return;
  const current = getActiveDraftChanges();
  reportsByCanvasCard.set(cardId, { revision, reports: next, draftId: projection?.draftId ?? current.draftId, draftRevision: projection?.draftRevision ?? current.revision });
  notifyDiagnostics();
}

export function clearCanvasStructuralProjectionReports(cardId: string): void {
  if (!reportsByCanvasCard.delete(cardId)) return;
  notifyDiagnostics();
}

export function pruneStructuralProjectionReports(changeIds: ReadonlySet<string>): void {
  if (changeIds.size === 0) return;
  for (const [cardId, canvasReports] of reportsByCanvasCard) {
    reportsByCanvasCard.set(cardId, {
      ...canvasReports,
      reports: canvasReports.reports.filter((report) => !changeIds.has(report.changeId)),
    });
  }
  notifyDiagnostics();
}

export function clearStructuralProjectionReports(): void {
  reportsByCanvasCard.clear();
  reportsByDocument = new WeakMap();
  notifyDiagnostics();
}

export function getStructuralChangeDiagnostics(changeId: string): StructuralChangeDiagnostic[] {
  const diagnostics: StructuralChangeDiagnostic[] = [];
  const host = reportsByDocument.get(document)?.find((report) => report.changeId === changeId);
  if (host) diagnostics.push({ ...host, document: "Inspect" });
  for (const [cardId, entry] of reportsByCanvasCard) {
    if (entry.draftId !== getActiveDraftChanges().draftId || entry.draftRevision !== getDraftChanges(entry.draftId).revision) continue;
    const report = entry.reports.find((candidate) => candidate.changeId === changeId);
    if (report) diagnostics.push({ ...report, document: `Canvas ${cardId}` });
  }
  return diagnostics;
}


/** Controller teardown/test hook. It is not a user-visible history operation. */
export function resetStructuralDeleteProjection(): void {
  for (const state of documentStates.values()) {
    for (const id of [...state.appliedOrder].reverse()) {
      const local = state.applied.get(id);
      if (local && shouldRestore(local)) restoreApplied(local);
    }
    state.observer?.disconnect();
    state.hiddenObserver?.disconnect();
  }
  documentStates.clear();
  reportsByDocument = new WeakMap();
  reportsByCanvasCard.clear();
  nextStructuralId = 1;
  diagnosticRevision = 0;
  notifyDiagnostics();
}

/** Restores this document's previews and disconnects its observer; canonical intent stays intact for a later remount. */
export function releaseDocumentProjection(doc: Document): void {
  const state = documentStates.get(doc);
  if (!state) {
    if (reportsByDocument.delete(doc)) notifyDiagnostics();
    return;
  }
  for (const id of [...state.appliedOrder].reverse()) {
    const local = state.applied.get(id);
    if (local && shouldRestore(local)) restoreApplied(local);
  }
  state.observer?.disconnect();
  state.hiddenObserver?.disconnect();
  documentStates.delete(doc);
  reportsByDocument.delete(doc);
  notifyDiagnostics();
}
