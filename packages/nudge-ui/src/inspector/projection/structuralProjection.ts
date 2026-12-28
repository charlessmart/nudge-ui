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
  captureStructuralTarget,
  isStillElementOf,
  resolveRenderedInstance,
  type ResolutionResult,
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
  structuralRefs,
  wrapIdOfRef,
} from "../changes/wrapperIdentity.ts";
import { inspectRootInvocations } from "../componentSemantics/adapterRegistry.ts";
import { parseDataSrc } from "../selection/resolveSelection.ts";
import { sourceSiteSelector } from "../selection/sourceSite.ts";
import { getElementComputedStyle } from "../runtime/domRealm.ts";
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
import {
  displaceChild,
  isDisplacedFrom,
  putBackChild,
  releaseDisplacedChildren,
  removeWrapper,
  spillFromWrapper,
  wrapChildren,
} from "./displacedChildren.ts";

export {
  isStructuralChange,
  isStructuralDelete,
  isStructuralMove,
  isStructuralProjectionReport,
  isStructuralUnwrap,
  isStructuralWrap,
} from "./structuralProjectionBoundary.ts";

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

export type StructuralWrapProblem = "empty" | "not-siblings" | "not-adjacent" | "text-between" | "illegal-parent";

export type StructuralWrapLegality =
  | { valid: true; parent: HTMLElement; elements: HTMLElement[] }
  | { valid: false; problem: StructuralWrapProblem; reason: StructuralProjectionReason };

function illegalWrap(problem: StructuralWrapProblem, reason: StructuralProjectionReason): StructuralWrapLegality {
  return { valid: false, problem, reason };
}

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

  const { display } = getElementComputedStyle(parent);
  if (display === "inline" || !canContainElement(parent, doc.createElement("div"))) {
    return illegalWrap("illegal-parent", "illegal-destination");
  }
  return { valid: true, parent, elements: ordered };
}

export type StructuralUnwrapProblem = "detached" | "illegal-parent" | "empty" | "contents-cannot-move";

export type StructuralUnwrapLegality =
  | { valid: true; parent: HTMLElement; children: HTMLElement[] }
  | { valid: false; problem: StructuralUnwrapProblem; reason: StructuralProjectionReason };

function illegalUnwrap(problem: StructuralUnwrapProblem, reason: StructuralProjectionReason): StructuralUnwrapLegality {
  return { valid: false, problem, reason };
}

function unwrapContents(element: HTMLElement): HTMLElement[] {
  return Array.from(element.querySelectorAll<HTMLElement>(`:scope > :not([${INSPECTOR_NODE_ATTR}])`))
    .filter((child) => !isDeletePreview(child));
}

export function getStructuralUnwrapLegality(element: HTMLElement): StructuralUnwrapLegality {
  const parent = element.parentElement;
  if (!element.isConnected || !parent || isDeletePreview(element)) return illegalUnwrap("detached", "target");
  if (parent === element.ownerDocument.documentElement) return illegalUnwrap("illegal-parent", "source-parent");
  const children = unwrapContents(element);
  if (children.length === 0) return illegalUnwrap("empty", "target");
  const { display } = getElementComputedStyle(parent);
  if (children.some((child) => !canContainElement(parent, child)) || (display === "inline" && children.some((child) => !isPhrasingElement(child)))) {
    return illegalUnwrap("contents-cannot-move", "illegal-destination");
  }
  return { valid: true, parent, children };
}

export interface StructuralChangeDiagnostic extends StructuralProjectionReport {
  document: "Inspect" | `Canvas ${string}`;
}

const INSPECTOR_NODE_ATTR = "data-nudge-ui";

function isInspectorNode(node: Node): boolean {
  return node.nodeType === 1 && (node as Element).hasAttribute(INSPECTOR_NODE_ATTR);
}

function isInspectorMutation({ type, addedNodes, removedNodes }: MutationRecord): boolean {
  return type === "childList" && [...addedNodes, ...removedNodes].every(isInspectorNode);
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
  fromParent: HTMLElement;
  anchor: HTMLElement | null;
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
  expectedParent: HTMLElement;
  expectedChildren: Element[];
  reason?: StructuralProjectionReason;
}

interface AppliedUnwrap {
  kind: "unwrap";
  status: StructuralProjectionStatus;
  preview: DeletePreview;
  parent: HTMLElement;
  nodes: Node[];
  expectedChildren: HTMLElement[];
  reason?: StructuralProjectionReason;
}

type AppliedStructuralChange = AppliedDelete | AppliedMove | AppliedWrap | AppliedUnwrap | UnresolvedStructuralChange;

interface DocumentProjectionState {
  applied: Map<string, AppliedStructuralChange>;
  appliedOrder: string[];
  snapshot: StructuralChange[];
  snapshotKey: string | null;
  observer: MutationObserver | null;
  hiddenObserver: MutationObserver | null;
  validationQueued: boolean;
  /** What a replay is replacing. Empty outside a replay. */
  replaced: ReadonlyMap<string, AppliedStructuralChange>;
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
  return [...snapshot];
}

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

function nearestFirst(children: readonly Element[], index: number): Element[] {
  return children
    .map((child, position) => ({ child, distance: Math.abs(position - index) }))
    .sort((left, right) => left.distance - right.distance)
    .map(({ child }) => child);
}

export function createStructuralMove(
  element: HTMLElement,
  destination: { parent: HTMLElement; before: Node | null },
  id = structuralId(),
): StructuralMove | null {
  const legality = getStructuralMoveLegality(element, destination);
  if (!legality.valid) return null;
  const { sourceParent: sourceParentElement, destinationParent } = legality;
  const beforeElement = shownElementFrom(legality.before) as HTMLElement | null;

  const target = captureStructuralTarget(element);
  const sourceParent = captureStructuralTarget(sourceParentElement);
  const parent = captureStructuralTarget(destinationParent);
  const before = beforeElement ? captureStructuralTarget(beforeElement) : null;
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
  styles?: readonly WrapperDeclaration[];
}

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
    replaced: new Map(),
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
  const viewWithObserver = doc.defaultView as ((Window & { MutationObserver?: typeof MutationObserver }) | null | undefined);
  return viewWithObserver?.MutationObserver ?? (typeof MutationObserver !== "undefined" ? MutationObserver : undefined);
}

function installDocumentObserver(doc: Document, state: DocumentProjectionState): void {
  const Observer = observerFor(doc);
  if (!Observer || !doc.documentElement) return;
  state.hiddenObserver = new Observer((records) => {
    const touchedUnwrap = records.some((record) => {
      for (const local of state.applied.values()) {
        if (local.kind === "unwrap" && local.preview.element === record.target) return true;
      }
      return false;
    });
    if (touchedUnwrap || hasRevealedDelete(state)) scheduleValidation(doc, state);
  });
  // The inspector adds probes when it reads styles, and a replay makes it read them again. Without this the two never stop.
  state.observer = new Observer((records) => {
    if (!records.every(isInspectorMutation)) scheduleValidation(doc, state);
  });
  state.observer.observe(doc.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["data-cid", "data-src", "data-cprops", "aria-label"],
  });
}

function hasRevealedDelete(state: DocumentProjectionState): boolean {
  for (const local of state.applied.values()) {
    if (local.kind === "delete" && !isStillHidden(local.preview)) return true;
  }
  return false;
}

/** The framework rebuilt an edited element, or now shows other code in it, so the edit has to find its own element again. */
function isDetached(doc: Document, state: DocumentProjectionState, changeId: string, local: AppliedStructuralChange): boolean {
  const change = state.snapshot.find((candidate) => candidate.id === changeId);
  // An app may also drop one of several elements for good. The rest then keep their preview.
  const wasRebuilt = (children: readonly Element[], refs: readonly WrappedElement[], elements: readonly HTMLElement[]): boolean =>
    children.some((child) => !child.isConnected)
      && refs.every(({ target }, index) => resolveRenderedInstance(doc, target, elements[index]).status === "resolved");
  if (local.kind === "delete" && change?.kind === "delete") return !isStillElementOf(local.preview.element, change.target);
  if (local.kind === "move" && change?.kind === "move") {
    // Without its original parent the element would stay behind after the framework removed that parent.
    return !local.fromParent.isConnected || !isStillElementOf(local.element, change.target);
  }
  if (local.kind === "unwrap" && change?.kind === "unwrap") {
    const { element } = local.preview;
    return !isStillElementOf(element, change.target)
      || Array.from(element.childNodes).some((node) => !isInspectorNode(node))
      || wasRebuilt(local.expectedChildren, change.children, local.expectedChildren);
  }
  if (local.kind === "wrap" && change?.kind === "wrap") {
    const takenOut = (element: HTMLElement): boolean => element.parentNode === local.parent && !isDisplacedFrom(element, local.parent);
    return !local.wrapper.isConnected
      || local.elements.some(takenOut)
      || !change.targets.some(({ target }) => local.elements.some((element) => isStillElementOf(element, target)))
      || wasRebuilt(local.expectedChildren, change.targets, local.elements);
  }
  return false;
}

/** Every replay redoes all structural edits, so an edit whose elements are on another page must not ask for one on each mutation. */
function mayResolve(doc: Document, state: DocumentProjectionState, changeId: string): boolean {
  const change = state.snapshot.find((candidate) => candidate.id === changeId);
  return change !== undefined && structuralRefs(change).every((ref) => {
    const wrapId = wrapIdOfRef(ref);
    if (wrapId !== null && state.applied.get(wrapId)?.kind === "unresolved") return mayResolve(doc, state, wrapId);
    const selector = sourceSiteSelector(ref.sourceSite.cid, ref.sourceSite.src);
    return selector === null || doc.querySelector(selector) !== null;
  });
}

function needsReplay(doc: Document, state: DocumentProjectionState): boolean {
  for (const [id, local] of state.applied) {
    if (local.kind === "unresolved" ? mayResolve(doc, state, id) : isDetached(doc, state, id, local)) return true;
  }
  return hasRevealedDelete(state);
}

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
    if (documentStates.get(doc) !== state) return;
    if (needsReplay(doc, state)) {
      rebuildForSnapshot(doc, state, state.snapshot, false);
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
  const { wrapper, parent } = local;
  for (const node of Array.from(wrapper.childNodes).reverse()) {
    if (isDisplacedFrom(node, parent)) putBackChild(node, parent, wrapper);
    // Whatever the framework put in the wrapper since then is app content and stays on the page.
    else if (!isInspectorNode(node)) spillFromWrapper(node, wrapper);
  }
  for (const element of local.elements) putBackChild(element, parent);
  removeWrapper(wrapper);
}

function restoreUnwrap(local: AppliedUnwrap): void {
  const { element } = local.preview;
  for (const node of [...local.nodes].reverse()) putBackChild(node, element);
  revealDeleted(local.preview);
}

function restoreApplied(local: AppliedStructuralChange): void {
  if (local.kind === "wrap") restoreWrap(local);
  else if (local.kind === "unwrap") restoreUnwrap(local);
  else if (local.kind === "move") putBackChild(local.element, local.fromParent);
  else if (local.kind === "delete" && local.status !== "overridden") revealDeleted(local.preview);
}

function rebuildForSnapshot(
  doc: Document,
  state: DocumentProjectionState,
  snapshot: readonly StructuralChange[],
  schedulePostReplayValidation = true,
): void {
  validateAppliedPreview(doc, state);

  const activeIds = new Set(snapshot.map((change) => change.id));
  const retainedOverrides = new Map<string, AppliedStructuralChange>();
  for (const [id, local] of state.applied) {
    // Only the siblings of a moved element changed, so the move itself still holds and is redone.
    if (local.kind === "move" && isDisplacedFrom(local.element, local.fromParent)) continue;
    if (local.status === "overridden" && activeIds.has(id)) retainedOverrides.set(id, local);
  }

  for (const id of [...state.appliedOrder].reverse()) {
    const local = state.applied.get(id);
    if (local) restoreApplied(local);
  }
  state.replaced = state.applied;
  state.applied = retainedOverrides;
  state.appliedOrder = [];
  state.snapshot = cloneSnapshot(snapshot);
  state.snapshotKey = JSON.stringify(snapshot);

  for (const change of snapshot) {
    const retained = state.applied.get(change.id);
    if (retained?.status === "overridden") continue;
    applyChangeToDocument(doc, state, change);
  }
  state.replaced = new Map();

  for (const local of state.applied.values()) {
    if (local.kind === "move" && local.status === "applied") {
      local.expectedParent = local.element.parentElement ?? local.expectedParent;
      local.expectedBefore = local.element.nextElementSibling as HTMLElement | null;
    }
    if (local.kind === "wrap" && local.status === "applied") {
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

function createWrapperElement(doc: Document, wrapId: string): HTMLElement {
  const wrapper = doc.createElement("div");
  wrapper.setAttribute("data-cid", WRAPPER_CID);
  wrapper.setAttribute("data-src", wrapperSource(wrapId));
  return wrapper;
}

/** Reusing the emptied wrapper keeps the selection on it. */
function emptiedWrapper(doc: Document, replaced: AppliedStructuralChange | undefined): HTMLElement | null {
  if (replaced?.kind !== "wrap") return null;
  const { wrapper } = replaced;
  return !wrapper.isConnected && wrapper.ownerDocument === doc && wrapper.childElementCount === 0 ? wrapper : null;
}

function applyWrapToDocument(doc: Document, state: DocumentProjectionState, change: StructuralWrap): void {
  const replaced = state.replaced.get(change.id);
  const elements: HTMLElement[] = [];
  for (const [index, { target }] of change.targets.entries()) {
    const resolved = resolveRenderedInstance(doc, target, replaced?.kind === "wrap" ? replaced.elements[index] : null);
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
  if (!isStillElementOf(legality.parent, change.parent)) {
    storeUnresolved(state, change.id, "missing", "source-parent");
    return;
  }
  const wrapper = emptiedWrapper(doc, replaced) ?? createWrapperElement(doc, change.id);
  wrapChildren(wrapper, legality.elements);
  state.applied.set(change.id, {
    kind: "wrap",
    status: "applied",
    wrapper,
    parent: legality.parent,
    elements: legality.elements,
    expectedParent: legality.parent,
    expectedChildren: [...legality.elements],
  });
  state.appliedOrder.push(change.id);
}

function applyUnwrapToDocument(doc: Document, state: DocumentProjectionState, change: StructuralUnwrap): void {
  const replaced = state.replaced.get(change.id);
  const target = resolveRenderedInstance(doc, change.target, replaced?.kind === "unwrap" ? replaced.preview.element : null);
  if (target.status !== "resolved") {
    storeUnresolved(state, change.id, target.status, "target");
    return;
  }
  const legality = getStructuralUnwrapLegality(target.element);
  if (!legality.valid) {
    storeUnresolved(state, change.id, "missing", legality.reason);
    return;
  }
  if (!isStillElementOf(legality.parent, change.parent)) {
    storeUnresolved(state, change.id, "missing", "source-parent");
    return;
  }
  const nodes = Array.from(target.element.childNodes);
  for (const node of nodes) displaceChild(node, legality.parent, target.element);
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

/** The anchor or the moved element shows which parent is meant. Only a move to the end of another parent has to find it by its text. */
function resolveDestinationParent(
  doc: Document,
  { source, destination }: StructuralMove,
  sourceParent: HTMLElement,
  before: HTMLElement | null,
): ResolutionResult {
  const known = before ? before.parentElement
    : JSON.stringify(source.parent) === JSON.stringify(destination.parent) ? sourceParent : null;
  if (!known) return resolveRenderedInstance(doc, destination.parent);
  return isStillElementOf(known, destination.parent) ? { status: "resolved", element: known } : { status: "missing" };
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
  const replaced = state.replaced.get(change.id);
  const target = resolveRenderedInstance(doc, change.target, replaced?.kind === "delete" ? replaced.preview.element
    : replaced?.kind === "move" ? replaced.element : null);
  if (target.status !== "resolved") {
    storeUnresolved(state, change.id, target.status, "target");
    return;
  }

  if (change.kind === "delete") {
    state.applied.set(change.id, { kind: "delete", status: "applied", preview: hideForDelete(target.element, change.id) });
    state.appliedOrder.push(change.id);
    return;
  }

  const sourceParent = target.element.parentElement;
  if (!sourceParent || !isStillElementOf(sourceParent, change.source.parent)) {
    storeUnresolved(state, change.id, "missing", "source-parent");
    return;
  }
  const before = change.destination.before
    ? resolveRenderedInstance(doc, change.destination.before, replaced?.kind === "move" ? replaced.anchor : null) : null;
  if (before && before.status !== "resolved") {
    storeUnresolved(state, change.id, before.status, "anchor");
    return;
  }
  const parent = resolveDestinationParent(doc, change, sourceParent, before?.element ?? null);
  if (parent.status !== "resolved") {
    storeUnresolved(state, change.id, parent.status, "destination-parent");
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
  displaceChild(target.element, legality.destinationParent, legality.before);
  state.applied.set(change.id, {
    kind: "move",
    status: "applied",
    element: target.element,
    fromParent,
    anchor: before?.element ?? null,
    expectedParent: legality.destinationParent,
    expectedBefore: target.element.nextElementSibling as HTMLElement | null,
  });
  state.appliedOrder.push(change.id);
}

function validationStatus(doc: Document, state: DocumentProjectionState, changeId: string, local: AppliedStructuralChange): StructuralProjectionStatus {
  if (local.kind === "unresolved") return local.status;
  if (isDetached(doc, state, changeId, local)) return "missing";
  if (local.status === "overridden") return "overridden";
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
    const children = Array.from(local.wrapper.children).filter((child) => !child.hasAttribute(INSPECTOR_NODE_ATTR));
    return local.wrapper.isConnected
      && local.wrapper.parentElement === local.expectedParent
      && children.length === local.expectedChildren.length
      && children.every((child, index) => child === local.expectedChildren[index])
      ? "applied"
      : "overridden";
  }
  return local.element.parentElement === local.expectedParent
    && local.element.nextElementSibling === local.expectedBefore
    ? "applied"
    : "overridden";
}

function validateAppliedPreview(doc: Document, state: DocumentProjectionState): void {
  let changed = false;
  for (const [id, local] of state.applied) {
    const status = validationStatus(doc, state, id, local);
    if (status !== local.status) {
      local.status = status;
      if (status === "overridden") local.reason = "react-override";
      changed = true;
    }
  }
  if (!changed) return;
  storeReports(doc, reportsForSnapshot(state, state.snapshot));
}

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

export function applyStructuralDeleteProjection(
  doc: Document,
  snapshot: readonly StructuralDelete[],
): StructuralProjectionReport[] {
  return applyStructuralProjection(doc, snapshot);
}

export function getStructuralProjectionReports(doc: Document): readonly StructuralProjectionReport[] {
  return reportsByDocument.get(doc) ?? [];
}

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


export function resetStructuralDeleteProjection(): void {
  for (const state of documentStates.values()) {
    for (const id of [...state.appliedOrder].reverse()) {
      const local = state.applied.get(id);
      if (local) restoreApplied(local);
    }
    state.observer?.disconnect();
    state.hiddenObserver?.disconnect();
  }
  for (const doc of documentStates.keys()) releaseDisplacedChildren(doc);
  documentStates.clear();
  reportsByDocument = new WeakMap();
  reportsByCanvasCard.clear();
  nextStructuralId = 1;
  diagnosticRevision = 0;
  notifyDiagnostics();
}

export function releaseDocumentProjection(doc: Document): void {
  const state = documentStates.get(doc);
  if (!state) {
    if (reportsByDocument.delete(doc)) notifyDiagnostics();
    return;
  }
  for (const id of [...state.appliedOrder].reverse()) {
    const local = state.applied.get(id);
    if (local) restoreApplied(local);
  }
  state.observer?.disconnect();
  state.hiddenObserver?.disconnect();
  releaseDisplacedChildren(doc);
  documentStates.delete(doc);
  reportsByDocument.delete(doc);
  notifyDiagnostics();
}
