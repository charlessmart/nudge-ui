import { draftIdForCard, getActiveDraftChanges, getDraftChanges, reconcileDraftChanges } from "../drafts/store.ts";
import { getCanvasCards } from "../canvas/canvasStore.ts";
import { getRegisteredFrames, getCanvasCardIdForDocument } from "../canvas/projection.ts";
import { applicationTarget, pageRoute, targetFromKey, type DraftTarget } from "../drafts/model.ts";
import { changeKey, tokenReference } from "../changes/model.ts";
import { selectorForManagedChange } from "../changes/managedStyleProjection.ts";
import {
  isComponentChange,
  isElementChange,
  isTextContentChange,
  isTokenChange,
  type ChangeRecord,
  type ElementChangeRecord,
  type PreviewableChangeRecord,
} from "../changes/types.ts";
import type { TokenEntry } from "../../css/model/index.ts";
import { verifyPreview } from "../projection/managedStylesheet.ts";
import { getBrowserCssInspection } from "../inspection/browserCssInspectionRegistry.ts";
import { getElementComputedStyle } from "../runtime/domRealm.ts";
import { resolveMovedRenderedInstance } from "../projection/renderedInstance.ts";
import { relocateSourceSite, sourceSiteSelector } from "../selection/sourceSite.ts";
import { boundRuntimeEvidence, normalizeRuntimeTag } from "../runtime/staticHtmlRuntimeIdentity.ts";
import {
  documentStateKey,
  type StructuralChange,
  type StructuralDelete,
  type StructuralMove,
  type StructuralUnwrap,
  type StructuralWrap,
} from "../projection/structuralProjection.ts";
import type { WrappedElement } from "../changes/structuralTypes.ts";
import { textWithoutDeletes } from "../projection/deletePreview.ts";
import type { RenderedInstanceRef } from "../changes/editModel.ts";
import { isWrapperElement, referencesWrapper, wrapIdOfStyleChange } from "../changes/wrapperIdentity.ts";
import {
  resolveTextProjectionTarget,
  resolveTextProjectionTextNode,
} from "../projection/textProjection.ts";
import type { DraftProjectionSource } from "../projection/draftProjection.ts";
import {
  isCanvasProjectionRevisionCurrent,
  restoreCanonicalFrameProjection,
  projectDraftToDocument,
} from "../canvas/projection.ts";

export interface HandoffOwner {
  readonly draftId: string;
  readonly draftRevision: number;
  readonly target: DraftTarget;
  readonly frameIds: readonly string[];
}

export function captureHandoffOwner(cardId?: string | null): HandoffOwner {
  const draftId = (cardId && draftIdForCard(cardId)) || getActiveDraftChanges().draftId;
  const workspace = getDraftChanges(draftId);
  return { draftId, draftRevision: workspace.revision, target: targetFromKey(draftId) ?? applicationTarget(),
    frameIds: getCanvasCards().filter((card) => draftIdForCard(card.id) === workspace.draftId).map((card) => card.id) };
}

export interface HandoffSnapshot {
  readonly owner: HandoffOwner;
  readonly changes: readonly ChangeRecord[];
  readonly structuralChanges: readonly StructuralChange[];
}

function stableJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableJsonValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, stableJsonValue(entry)]),
  );
}

function stableSerialized(value: unknown): string {
  return JSON.stringify(stableJsonValue(value));
}

/** The page an edit was made on is context for the reader; the same request from another page is still the same request. */
export function handoffChangeFingerprint(change: ChangeRecord): string {
  return stableSerialized({ ...change, page: undefined });
}

export function handoffStructuralFingerprint(change: StructuralChange): string {
  return stableSerialized({ ...change, page: undefined });
}

function requestedStyleValue(change: PreviewableChangeRecord): string {
  if (isTokenChange(change)) return change.rawValue;
  if (change.newToken) return tokenReference(change.newToken);
  return change.rawValue ?? "";
}

function queryTargets(doc: Document, selector: string | null): HTMLElement[] {
  if (!selector) return [];
  try {
    return Array.from(doc.querySelectorAll<HTMLElement>(selector));
  } catch {
    return [];
  }
}

function styleTargets(change: PreviewableChangeRecord, doc: Document): HTMLElement[] {
  if (isTokenChange(change)) return queryTargets(doc, change.selector);
  if (change.scope === "rendered-instance") {
    const resolved = change.instanceOverride
      ? resolveMovedRenderedInstance(doc, change.instanceOverride.target)
      : null;
    return resolved?.status === "resolved" ? [resolved.element] : [];
  }
  const targets = queryTargets(doc, selectorForManagedChange(change));
  const evidence = change.sourceEvidence;
  if (targets.length > 0 || !evidence || change.column === undefined) return targets;
  const site = relocateSourceSite(doc, { cid: change.cid, src: `${change.file}:${change.line}:${change.column}` }, (element) =>
    normalizeRuntimeTag(element.tagName) === evidence.tagName
    && boundRuntimeEvidence(element.getAttribute("data-cprops")) === evidence.props);
  return site ? queryTargets(doc, sourceSiteSelector(site.cid, site.src)) : [];
}

function paintedBeforeEdit(change: ElementChangeRecord, target: HTMLElement, oldToken: TokenEntry): string {
  if (change.oldRawValue) return change.oldRawValue.trim();
  const probe = target.ownerDocument.createElement("span");
  probe.setAttribute("data-nudge-ui", "value-probe");
  probe.style.setProperty(change.property, tokenReference(oldToken), "important");
  probe.style.setProperty("position", "fixed", "important");
  probe.style.setProperty("visibility", "hidden", "important");
  target.appendChild(probe);
  const painted = getElementComputedStyle(probe).getPropertyValue(change.property).trim();
  probe.remove();
  return painted;
}

/** Equal-paint token edits are decided by the authored value; unreadable declarations stay unresolved. */
function authoredTokenAgrees(change: PreviewableChangeRecord, target: HTMLElement): boolean {
  if (isTokenChange(change) || !change.oldToken) return true;
  const painted = getElementComputedStyle(target).getPropertyValue(change.property).trim();
  if (painted !== paintedBeforeEdit(change, target, change.oldToken)) return true;
  const row = getBrowserCssInspection(target.ownerDocument).inspect(target, { cascade: "authored", state: "base" }).properties
    .find((candidate) => candidate.property === change.property || candidate.sourceProperty === change.property);
  if (!row || row.evidence.inaccessibleStylesheet) return false;
  const written = row.tokenName;
  if (change.newToken) return written === change.newToken.name || written === change.newToken.cssName;
  return written !== change.oldToken.name && written !== change.oldToken.cssName;
}

function verifyStyle(change: PreviewableChangeRecord, doc: Document): boolean {
  if (!isTokenChange(change) && (change.state ?? "base") !== "base") return false;
  const targets = styleTargets(change, doc);
  const requested = requestedStyleValue(change);
  return requested.length > 0
    && targets.length > 0
    && targets.every((target) => verifyPreview(target, change.property, requested).status === "applied"
      && authoredTokenAgrees(change, target));
}

function verifyText(change: Extract<ChangeRecord, { kind: "text-content" }>, doc: Document): boolean {
  let target = change.target;
  let resolved = resolveTextProjectionTarget(doc, target, change.after);
  if (resolved.status === "missing") {
    const sourceSite = relocateSourceSite(doc, target.sourceSite, (element) =>
      element.getAttribute("data-cprops") === target.props && element.getAttribute("aria-label") === target.ariaLabel);
    if (sourceSite) {
      target = { ...target, sourceSite };
      resolved = resolveTextProjectionTarget(doc, target, change.after);
    }
  }
  if (resolved.status !== "resolved") return false;
  const node = resolveTextProjectionTextNode(resolved.element, target, change.after);
  if (node) return node.nodeValue === change.after;
  return target.textNodePath === undefined
    && change.after.length === 0
    && (resolved.element.textContent ?? "") === "";
}

function verifyStructuralDelete(change: StructuralDelete, doc: Document): boolean {
  if (!change.route || !change.state || !doc.location) return false;
  let currentRoute: string;
  try {
    const url = new URL(doc.location.href);
    url.hash = "";
    currentRoute = url.href;
  } catch {
    return false;
  }
  return currentRoute === change.route
    && documentStateKey(doc) === change.state
    && resolveMovedRenderedInstance(doc, change.target).status === "missing";
}

function verifyStructuralMove(change: StructuralMove, doc: Document): boolean {
  const target = resolveMovedRenderedInstance(doc, change.target);
  if (target.status !== "resolved") return false;
  const parent = resolveMovedRenderedInstance(doc, change.destination.parent);
  if (parent.status !== "resolved") return false;
  if (target.element.parentElement !== parent.element) return false;
  if (!change.destination.before) return target.element.nextElementSibling === null;
  const before = resolveMovedRenderedInstance(doc, change.destination.before);
  return before.status === "resolved" && target.element.nextElementSibling === before.element;
}

function verifiedStructuralChangeIds(
  eligible: readonly StructuralChange[],
  doc: Document,
): Set<string> {
  const verified = new Set<string>();
  for (const change of eligible) {
    if (change.kind === "wrap") continue;
    const applied = change.kind === "delete"
      ? verifyStructuralDelete(change, doc)
      : change.kind === "unwrap"
        ? verifyStructuralUnwrap(change, doc)
        : verifyStructuralMove(change, doc);
    if (applied) verified.add(change.id);
  }
  return verified;
}

const SOURCE_FILE = /^(.*):\d+:\d+$/;

function sourceFileOf(src: string | null): string | null {
  return src ? SOURCE_FILE.exec(src)?.[1] ?? null : null;
}

function renderedText(element: Element): string | null {
  return textWithoutDeletes(element).replace(/\s+/g, " ").trim().slice(0, 120) || null;
}

function hasRenderedEvidence(ref: RenderedInstanceRef): boolean {
  return ref.locator.text !== null || ref.locator.props !== null || (ref.locator.ariaLabel ?? null) !== null;
}

function matchesShiftedSite(element: Element, ref: RenderedInstanceRef, tagName: string | null): boolean {
  const file = sourceFileOf(ref.sourceSite.src);
  return file !== null
    && element.getAttribute("data-cid") === ref.sourceSite.cid
    && sourceFileOf(element.getAttribute("data-src")) === file
    && (tagName === null || element.localName === tagName)
    && element.getAttribute("data-cprops") === ref.locator.props
    && renderedText(element) === ref.locator.text
    && element.getAttribute("aria-label") === (ref.locator.ariaLabel ?? null);
}

function writtenTarget(doc: Document, element: WrappedElement): HTMLElement | null {
  const tagName = element.site === element.target.sourceSite.src ? element.name : null;
  const exact = resolveMovedRenderedInstance(doc, element.target);
  if (exact.status === "resolved" && (tagName === null || exact.element.localName === tagName)) return exact.element;
  if (!hasRenderedEvidence(element.target)) return null;
  const matches = Array.from(doc.querySelectorAll<HTMLElement>("[data-cid][data-src]"))
    .filter((candidate) => matchesShiftedSite(candidate, element.target, tagName));
  return matches.length === 1 ? matches[0]! : null;
}

function writtenWrapper(wrap: StructuralWrap, doc: Document): HTMLElement | null {
  const elements: HTMLElement[] = [];
  for (const element of wrap.targets) {
    const written = writtenTarget(doc, element);
    if (!written) return null;
    elements.push(written);
  }
  const wrapper = elements[0]!.parentElement;
  if (!wrapper || isWrapperElement(wrapper) || elements.some((element) => element.parentElement !== wrapper)) return null;
  const children = Array.from(wrapper.children);
  const start = children.indexOf(elements[0]!);
  if (!elements.every((element, index) => children[start + index] === element)) return null;
  const parent = resolveMovedRenderedInstance(doc, wrap.parent);
  const isParent = (candidate: Element): boolean => parent.status === "resolved"
    ? candidate === parent.element
    : hasRenderedEvidence(wrap.parent) && matchesShiftedSite(candidate, wrap.parent, wrap.parentTag);
  for (let ancestor = wrapper.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (isParent(ancestor)) return wrapper;
  }
  return null;
}

function verifyStructuralUnwrap(change: StructuralUnwrap, doc: Document): boolean {
  const elements: HTMLElement[] = [];
  for (const child of change.children) {
    const written = writtenTarget(doc, child);
    if (!written) return false;
    elements.push(written);
  }
  const parent = elements[0]!.parentElement;
  if (!parent || elements.some((element) => element.parentElement !== parent)) return false;
  const children = Array.from(parent.children);
  if (elements.some((element, index) => index > 0 && children.indexOf(element) < children.indexOf(elements[index - 1]!))) return false;
  const resolved = resolveMovedRenderedInstance(doc, change.parent);
  return resolved.status === "resolved"
    ? resolved.element === parent
    : hasRenderedEvidence(change.parent) && matchesShiftedSite(parent, change.parent, change.parentTag);
}

export interface VerifiedWraps {
  structuralIds: Set<string>;
  changeKeys: Set<string>;
}

export function verifiedWraps(
  eligibleStructural: readonly StructuralChange[],
  eligibleChanges: readonly ChangeRecord[],
  current: { readonly changes: readonly ChangeRecord[]; readonly structuralChanges: readonly StructuralChange[] },
  doc: Document,
): VerifiedWraps {
  const verified: VerifiedWraps = { structuralIds: new Set(), changeKeys: new Set() };
  const eligibleKeys = new Set(eligibleChanges.map(changeKey));
  for (const wrap of eligibleStructural) {
    if (wrap.kind !== "wrap") continue;
    const self = new Set([wrap.id]);
    if (current.structuralChanges.some((change) => change.id !== wrap.id && referencesWrapper(change, self))) continue;
    const styles = current.changes.filter((change): change is ElementChangeRecord =>
      isElementChange(change) && wrapIdOfStyleChange(change) === wrap.id);
    if (styles.some((style) => !eligibleKeys.has(changeKey(style)) || (style.state ?? "base") !== "base")) continue;
    const wrapper = writtenWrapper(wrap, doc);
    if (!wrapper || !styles.every((style) => {
      const requested = requestedStyleValue(style);
      return requested.length > 0 && verifyPreview(wrapper, style.property, requested).status === "applied";
    })) continue;
    verified.structuralIds.add(wrap.id);
    for (const style of styles) verified.changeKeys.add(changeKey(style));
  }
  return verified;
}

export function verifiedChangeKeys(
  sentChanges: readonly ChangeRecord[],
  doc: Document = document,
): Set<string> {
  const verified = new Set<string>();
  for (const change of sentChanges) {
    if (isComponentChange(change)) continue;
    if (isElementChange(change) && wrapIdOfStyleChange(change) !== null) continue;
    const applied = isTextContentChange(change)
      ? verifyText(change, doc)
      : verifyStyle(change, doc);
    if (applied) verified.add(changeKey(change));
  }
  return verified;
}

function afterBrowserPaint(doc: Document): Promise<void> {
  const ownerWindow = doc.defaultView;
  const requestFrame = ownerWindow?.requestAnimationFrame.bind(ownerWindow);
  if (!ownerWindow || !requestFrame) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve();
    };
    const timeout = setTimeout(finish, 250);
    requestFrame(() => {
      if (doc.defaultView !== ownerWindow) return finish();
      requestFrame(finish);
    });
  });
}

export async function verifyAndReconcileHandoff(
  snapshot: HandoffSnapshot,
  doc: Document | null = handoffDocument(snapshot.owner),
): Promise<number> {
  if (!doc || !documentBelongsToHandoff(doc, snapshot.owner)) return 0;
  const applyProjection = (snapshot: DraftProjectionSource): Promise<number | null> =>
    projectDraftToDocument(doc, snapshot);
  const sentByKey = new Map(
    snapshot.changes.map((change) => [changeKey(change), handoffChangeFingerprint(change)]),
  );
  const current = getDraftChanges(snapshot.owner.draftId).changes;
  const eligible = current.filter(
    (change) => sentByKey.get(changeKey(change)) === handoffChangeFingerprint(change),
  );
  const eligibleKeys = new Set(eligible.map(changeKey));
  const remaining = current.filter((change) => !eligibleKeys.has(changeKey(change)));

  const sentStructural = new Map(
    snapshot.structuralChanges.map((change) => [change.id, handoffStructuralFingerprint(change)]),
  );
  const currentStructural = getDraftChanges(snapshot.owner.draftId).structuralChanges;
  const eligibleStructural = currentStructural.filter(
    (change) => sentStructural.get(change.id) === handoffStructuralFingerprint(change),
  );
  const eligibleStructuralIds = new Set(eligibleStructural.map((change) => change.id));
  const remainingStructural = currentStructural.filter((change) => !eligibleStructuralIds.has(change.id));

  try {
    const currentWorkspace = getDraftChanges(snapshot.owner.draftId);
    const previewRevision = await applyProjection({
      revision: currentWorkspace.revision,
      changes: remaining,
      structuralChanges: remainingStructural,
    });
    if (previewRevision === null) return 0;
    await afterBrowserPaint(doc);
    if (!documentBelongsToHandoff(doc, snapshot.owner)) return 0;
    if (!isCanvasProjectionRevisionCurrent(doc, previewRevision)) return 0;
    const verified = verifiedChangeKeys(eligible, doc);
    const verifiedStructural = verifiedStructuralChangeIds(eligibleStructural, doc);
    const wraps = verifiedWraps(eligibleStructural, eligible, getDraftChanges(snapshot.owner.draftId), doc);
    for (const id of wraps.structuralIds) verifiedStructural.add(id);
    for (const key of wraps.changeKeys) verified.add(key);
    const currentByKey = new Map(
      getDraftChanges(snapshot.owner.draftId).changes.map((change) => [changeKey(change), handoffChangeFingerprint(change)]),
    );
    const stillVerified = new Set(
      [...verified].filter((key) => currentByKey.get(key) === sentByKey.get(key)),
    );
    const currentStructuralById = new Map(
      getDraftChanges(snapshot.owner.draftId).structuralChanges.map((change) => [change.id, handoffStructuralFingerprint(change)]),
    );
    const stillVerifiedStructural = new Set(
      [...verifiedStructural].filter(
        (id) => currentStructuralById.get(id) === sentStructural.get(id),
      ),
    );
    if (!isCanvasProjectionRevisionCurrent(doc, previewRevision)) return 0;
    if (!documentBelongsToHandoff(doc, snapshot.owner)) return 0;
    return reconcileDraftChanges(snapshot.owner.draftId, stillVerified, stillVerifiedStructural);
  } finally {
    await restoreCanonicalFrameProjection(doc);
  }
}

/** The frame still edits the sent draft and has not moved since its last report, which may be another URL. */
export function documentBelongsToHandoff(doc: Document, owner: HandoffOwner): boolean {
  const id = getCanvasCardIdForDocument(doc);
  if (!id || draftIdForCard(id) !== owner.draftId) return false;
  if (owner.target.kind !== "application") return true;
  const content = getCanvasCards().find((card) => card.id === id)?.content;
  return content?.kind === "route"
    && pageRoute(doc.location.href) === pageRoute(content.url);
}

function handoffDocument(owner: HandoffOwner): Document | null {
  for (const [id, frame] of getRegisteredFrames()) {
    if (draftIdForCard(id) !== owner.draftId) continue;
    const doc = frame.contentDocument;
    if (doc && documentBelongsToHandoff(doc, owner)) return doc;
  }
  return null;
}


