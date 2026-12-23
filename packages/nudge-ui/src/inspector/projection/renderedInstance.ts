import type { FrameProjection } from "../canvas/projection.ts";
import { getActiveDraftChanges, getDraftChanges } from "../drafts/store.ts";
import { inspectRootInvocations } from "../componentSemantics/adapterRegistry.ts";
import { escapeAttrValue } from "./cssEscapes.ts";
import { isNudgeUiDev } from "../runtime/devFlag.ts";
import { getNudgeUiRuntimeConfig } from "../runtime/runtimeConfig.ts";
import { parseDataSrc } from "../selection/resolveSelection.ts";
import { relocateSourceSite, sourceSiteSelector } from "../selection/sourceSite.ts";
import { isRenderedInstanceOverride } from "../changes/editModel.ts";
import type { RenderedInstanceOverride, RenderedInstanceRef, SourceSiteRef } from "../changes/editModel.ts";
import { trailEvidence } from "../runtime/componentTrail.ts";
import { boundRuntimeEvidence, isRuntimeGeneratedSource, normalizeRuntimeTag, runtimeDomPath } from "../runtime/staticHtmlRuntimeIdentity.ts";
import { isWrapperSource } from "../changes/wrapperIdentity.ts";
import { textWithoutDeletes } from "./deletePreview.ts";

export { isRenderedInstanceOverride, isRenderedInstanceRef } from "../changes/editModel.ts";
export type { RenderedInstanceOverride, RenderedInstanceRef, SourceSiteRef } from "../changes/editModel.ts";

export type ResolutionResult =
  | { status: "resolved"; element: HTMLElement }
  | { status: "missing" }
  | { status: "ambiguous" };

export type DocumentProjectionStatus = "applied" | "missing" | "ambiguous" | "overridden";

export interface DocumentProjectionReport {
  overrideId: string;
  status: DocumentProjectionStatus;
}

export interface RenderedInstanceChangeDiagnostic extends DocumentProjectionReport {
  document: "Inspect" | `Canvas ${string}`;
}

const PROJECTION_ATTR = "data-projection-instance";

interface AppliedProjection {
  override: RenderedInstanceOverride;
  element: HTMLElement | null;
  status: DocumentProjectionStatus;
}

interface DocumentProjectionState {
  applied: Map<string, AppliedProjection>;
  snapshotKey: string | null;
  observer: MutationObserver | null;
  validationQueued: boolean;
}

interface CanvasReports {
  draftId: string;
  draftRevision: number;
  revision: number;
  reports: DocumentProjectionReport[];
}

let nextOverrideId = 1;
let transientTargets = new WeakMap<HTMLElement, RenderedInstanceOverride>();
let canonicalOverrides = new Map<string, RenderedInstanceOverride>();
let reportsByDocument = new WeakMap<Document, DocumentProjectionReport[]>();
const documentStates = new Map<Document, DocumentProjectionState>();
const reportsByCanvasCard = new Map<string, CanvasReports>();
const diagnosticListeners = new Set<() => void>();
let diagnosticRevision = 0;

function normalizedText(el: HTMLElement): string | null {
  return textWithoutDeletes(el).replace(/\s+/g, " ").trim().slice(0, 120) || null;
}

function candidates(doc: Document, sourceSite: SourceSiteRef): HTMLElement[] {
  const selector = sourceSiteSelector(sourceSite.cid, sourceSite.src);
  if (!selector) return [];
  try {
    return Array.from(doc.querySelectorAll<HTMLElement>(selector));
  } catch {
    return [];
  }
}

function rootCallsites(el: HTMLElement): string[] {
  return (inspectRootInvocations(el) ?? []).map(({ callsiteId }) => callsiteId);
}

/** The list ends early while an outer component also renders something else, so only the part both have has to agree. */
function callsitesAgree(el: HTMLElement, { locator }: RenderedInstanceRef, agree: (site: string, expected: string) => boolean): boolean {
  const expected = locator.callsites;
  return !expected || rootCallsites(el).every((site, index) => index >= expected.length || agree(site, expected[index]!));
}

function isSameFile(site: string, expected: string): boolean {
  return parseDataSrc(site)?.file === parseDataSrc(expected)?.file;
}

export function captureRenderedInstance(el: HTMLElement): RenderedInstanceRef | null {
  const cid = el.getAttribute("data-cid") ?? "";
  const src = el.getAttribute("data-src") ?? "";
  const sourceSite = { cid, src };
  const sourceCandidates = candidates(el.ownerDocument, sourceSite);
  const occurrence = sourceCandidates.indexOf(el);
  if (!cid || occurrence < 0) return null;
  if (isWrapperSource(src)) {
    return { sourceSite, locator: { kind: "evidence", occurrence: 0, props: null, text: null, ariaLabel: null } };
  }
  const callsites = rootCallsites(el);
  return {
    sourceSite,
    locator: {
      kind: "evidence",
      occurrence,
      props: el.getAttribute("data-cprops"),
      text: normalizedText(el),
      ariaLabel: el.getAttribute("aria-label"),
      ...(isRuntimeGeneratedSource(src) ? {
        tagName: normalizeRuntimeTag(el.tagName),
        domPath: runtimeDomPath(el),
        elementId: boundRuntimeEvidence(el.id || null),
        ...trailEvidence(el),
      } : {}),
      ...(callsites.length > 0 ? { callsites } : {}),
    },
  };
}

/** `current` is the element an edit is already on. It keeps the edit when its text changes. */
export function resolveRenderedInstance(doc: Document, ref: RenderedInstanceRef, current?: HTMLElement | null): ResolutionResult {
  const sourceCandidates = candidates(doc, ref.sourceSite);
  const found = resolveByEvidence(sourceCandidates, ref);
  if (found.status === "resolved") return found;
  if (current && isStillElementOf(current, ref)) return { status: "resolved", element: current };
  const [only] = sourceCandidates;
  return ref.locator.unique && only && sourceCandidates.length === 1 && callsitesAgree(only, ref, Object.is)
    ? { status: "resolved", element: only } : found;
}

function resolveByEvidence(sourceCandidates: readonly HTMLElement[], ref: RenderedInstanceRef): ResolutionResult {
  if (isWrapperSource(ref.sourceSite.src)) {
    if (sourceCandidates.length === 0) return { status: "missing" };
    return sourceCandidates.length === 1 ? { status: "resolved", element: sourceCandidates[0]! } : { status: "ambiguous" };
  }
  const { props, text, ariaLabel = null, invocation } = ref.locator;
  if (!invocation && sourceCandidates.length > 1 && props === null && text === null && ariaLabel === null) {
    return { status: "ambiguous" };
  }
  // Only the file, because most hosts do not report the new line of a call site.
  let matchingEvidence = sourceCandidates.filter((element) => hasEvidence(element, ref) && callsitesAgree(element, ref, isSameFile));
  if (invocation) {
    const scoped: HTMLElement[] = [];
    for (const element of matchingEvidence) {
      const invocations = inspectRootInvocations(element);
      if (invocations === null) return { status: "ambiguous" };
      if (invocations.some((candidate) => candidate.callsiteId === invocation.callsiteId)) scoped.push(element);
    }
    matchingEvidence = scoped;
  }
  if (matchingEvidence.length === 0) return { status: "missing" };
  if (matchingEvidence.length > 1) return { status: "ambiguous" };
  return { status: "resolved", element: matchingEvidence[0]! };
}

export function resolveMovedRenderedInstance(doc: Document, ref: RenderedInstanceRef): ResolutionResult {
  const exact = resolveRenderedInstance(doc, ref);
  if (exact.status !== "missing") return exact;
  const { props, ariaLabel = null } = ref.locator;
  const sourceSite = relocateSourceSite(doc, ref.sourceSite, (element) =>
    element.getAttribute("data-cprops") === props && element.getAttribute("aria-label") === ariaLabel);
  if (!sourceSite) return exact;
  const moved = resolveRenderedInstance(doc, { sourceSite, locator: { ...ref.locator, unique: undefined } });
  return moved.status === "missing" ? { status: "ambiguous" } : moved;
}

export function captureStructuralTarget(el: HTMLElement): RenderedInstanceRef | null {
  const ref = captureRenderedInstance(el);
  if (!ref) return null;
  const { src } = ref.sourceSite;
  const keepsItsLine = isRuntimeGeneratedSource(src) || (!isWrapperSource(src) && followsMovedCode());
  if (keepsItsLine && candidates(el.ownerDocument, ref.sourceSite).length === 1) {
    return { ...ref, locator: { ...ref.locator, unique: true } };
  }
  const evidence = { ...ref.locator, callsites: undefined };
  if (resolveRenderedInstance(el.ownerDocument, { ...ref, locator: evidence }).status !== "ambiguous") return ref;
  const invocation = inspectRootInvocations(el)?.find((candidate) => {
    const resolved = resolveRenderedInstance(el.ownerDocument, { ...ref, locator: { ...evidence, invocation: candidate } });
    return resolved.status === "resolved" && resolved.element === el;
  });
  return invocation ? { ...ref, locator: { ...ref.locator, invocation } } : ref;
}

function isAtSourceSite(el: HTMLElement, { sourceSite }: RenderedInstanceRef): boolean {
  return (el.getAttribute("data-cid") ?? "") === sourceSite.cid && (el.getAttribute("data-src") ?? "") === sourceSite.src;
}

function hasEvidence(el: HTMLElement, { locator }: RenderedInstanceRef): boolean {
  return el.getAttribute("data-cprops") === locator.props
    && normalizedText(el) === locator.text
    && el.getAttribute("aria-label") === (locator.ariaLabel ?? null);
}

export function matchesRenderedInstanceEvidence(el: HTMLElement, ref: RenderedInstanceRef): boolean {
  return isAtSourceSite(el, ref) && (isWrapperSource(ref.sourceSite.src) || hasEvidence(el, ref));
}

/** Without that report, a save can put an edited element on another line and another element on its line. */
function followsMovedCode(): boolean {
  return getNudgeUiRuntimeConfig().host === "vite-react";
}

/** Its text can change while it shows the same code. On another line it shows other code, which the framework does when it reuses an element. */
export function isStillElementOf(el: HTMLElement, ref: RenderedInstanceRef): boolean {
  if (!el.isConnected) return false;
  return isAtSourceSite(el, ref)
    || (!followsMovedCode() && !isWrapperSource(ref.sourceSite.src) && el.getAttribute("data-cid") === ref.sourceSite.cid && hasEvidence(el, ref));
}

export function buildRenderedInstanceOverride(el: HTMLElement): RenderedInstanceOverride | null {
  const target = captureRenderedInstance(el);
  if (!target) return null;
  return buildRenderedInstanceOverrideForTarget(target);
}

export function buildRenderedInstanceOverrideForTarget(target: RenderedInstanceRef): RenderedInstanceOverride {
  return {
    id: `override-${crypto.randomUUID?.() ?? nextOverrideId++}`,
    target,
  };
}

export function createRenderedInstanceOverride(el: HTMLElement): RenderedInstanceOverride | null {
  const override = buildRenderedInstanceOverride(el);
  if (!override) return null;
  transientTargets.set(el, override);
  return override;
}

export function getRenderedInstanceOverride(el: HTMLElement): RenderedInstanceOverride | null {
  const transient = transientTargets.get(el);
  if (transient) return transient;
  const id = el.getAttribute(PROJECTION_ATTR);
  return id ? canonicalOverrides.get(id) ?? null : null;
}

export function clearRenderedInstanceOverride(el: HTMLElement): RenderedInstanceOverride | null {
  const override = getRenderedInstanceOverride(el);
  transientTargets.delete(el);
  return override;
}

export function instanceSelector(override: RenderedInstanceOverride): string | null {
  const source = sourceSiteSelector(override.target.sourceSite.cid, override.target.sourceSite.src);
  return source ? `${source}[${PROJECTION_ATTR}="${escapeAttrValue(override.id)}"]` : null;
}

export function collectRenderedInstanceOverrides(
  changes: ReadonlyArray<unknown>,
): RenderedInstanceOverride[] {
  const result = new Map<string, RenderedInstanceOverride>();
  for (const change of changes) {
    if (!change || typeof change !== "object") continue;
    const candidate = change as { scope?: unknown; instanceOverride?: unknown };
    if (candidate.scope === "rendered-instance" && isRenderedInstanceOverride(candidate.instanceOverride)) {
      result.set(candidate.instanceOverride.id, candidate.instanceOverride);
    }
  }
  return [...result.values()];
}

function notifyDiagnostics(): void {
  diagnosticRevision += 1;
  for (const listener of diagnosticListeners) listener();
}

function sameReports(a: readonly DocumentProjectionReport[], b: readonly DocumentProjectionReport[]): boolean {
  return a.length === b.length && a.every((report, index) =>
    report.overrideId === b[index]?.overrideId && report.status === b[index]?.status);
}

function reportsForSnapshot(state: DocumentProjectionState, overrides: readonly RenderedInstanceOverride[]): DocumentProjectionReport[] {
  return overrides.map((override) => ({
    overrideId: override.id,
    status: state.applied.get(override.id)?.status ?? "missing",
  }));
}

function storeReports(doc: Document, reports: DocumentProjectionReport[]): void {
  const before = reportsByDocument.get(doc) ?? [];
  reportsByDocument.set(doc, reports);
  if (!sameReports(before, reports)) notifyDiagnostics();
}

function validationStatus(doc: Document, applied: AppliedProjection): DocumentProjectionStatus {
  if (applied.status === "overridden") return "overridden";
  if (!applied.element
    || applied.element.getAttribute(PROJECTION_ATTR) !== applied.override.id) return "overridden";
  const resolved = resolveRenderedInstance(doc, applied.override.target, applied.element);
  return resolved.status === "resolved" && resolved.element === applied.element ? "applied" : "overridden";
}

/** The element is not on the page yet, or the framework rebuilt it and the edit has to find its replacement. */
function attach(doc: Document, applied: AppliedProjection): DocumentProjectionStatus {
  const resolved = resolveRenderedInstance(doc, applied.override.target, applied.element);
  applied.element = resolved.status === "resolved" ? resolved.element : null;
  applied.element?.setAttribute(PROJECTION_ATTR, applied.override.id);
  return resolved.status === "resolved" ? "applied" : resolved.status;
}

function validateAppliedProjection(doc: Document, state: DocumentProjectionState): void {
  let changed = false;
  for (const applied of state.applied.values()) {
    const status = applied.element?.isConnected ? validationStatus(doc, applied) : attach(doc, applied);
    if (status !== applied.status) {
      applied.status = status;
      changed = true;
    }
  }
  if (changed) storeReports(doc, reportsForSnapshot(state, [...canonicalOverrides.values()]));
}

function scheduleValidation(doc: Document, state: DocumentProjectionState): void {
  if (state.validationQueued || state.applied.size === 0) return;
  state.validationQueued = true;
  queueMicrotask(() => {
    state.validationQueued = false;
    validateAppliedProjection(doc, state);
  });
}

function getDocumentState(doc: Document): DocumentProjectionState {
  let state = documentStates.get(doc);
  if (state) return state;
  state = {
    applied: new Map(),
    snapshotKey: null,
    observer: null,
    validationQueued: false,
  };
  const Observer = doc.defaultView?.MutationObserver;
  if (Observer && doc.documentElement) {
    state.observer = new Observer(() => scheduleValidation(doc, state!));
    state.observer.observe(doc.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["data-cid", "data-src", "data-cprops", "aria-label", PROJECTION_ATTR],
    });
  }
  documentStates.set(doc, state);
  return state;
}

export function applyRenderedInstanceProjection(
  doc: Document,
  overrides: ReadonlyArray<RenderedInstanceOverride>,
): DocumentProjectionReport[] {
  if (!isNudgeUiDev()) return [];
  const state = getDocumentState(doc);
  setCanonicalRenderedInstanceOverrides(overrides);
  const key = JSON.stringify(overrides);
  if (state.snapshotKey === key) {
    const reports = reportsForSnapshot(state, overrides);
    storeReports(doc, reports);
    return reports;
  }

  for (const marker of Array.from(doc.querySelectorAll<HTMLElement>(`[${PROJECTION_ATTR}]`))) {
    marker.removeAttribute(PROJECTION_ATTR);
  }
  const previous = state.applied;
  state.applied = new Map();
  state.snapshotKey = key;
  for (const override of overrides) {
    const applied: AppliedProjection = { override, element: previous.get(override.id)?.element ?? null, status: "missing" };
    applied.status = attach(doc, applied);
    state.applied.set(override.id, applied);
  }
  const reports = reportsForSnapshot(state, overrides);
  storeReports(doc, reports);
  return reports;
}

export function setCanonicalRenderedInstanceOverrides(
  overrides: ReadonlyArray<RenderedInstanceOverride>,
): void {
  canonicalOverrides = new Map(overrides.map((override) => [override.id, override]));
}

export function getRenderedInstanceProjectionReports(doc: Document): readonly DocumentProjectionReport[] {
  return reportsByDocument.get(doc) ?? [];
}

export function subscribeRenderedInstanceDiagnostics(listener: () => void): () => void {
  diagnosticListeners.add(listener);
  return () => diagnosticListeners.delete(listener);
}

export function getRenderedInstanceDiagnosticRevision(): number {
  return diagnosticRevision;
}

export function recordCanvasRenderedInstanceProjectionReports(
  cardId: string,
  revision: number,
  reports: readonly DocumentProjectionReport[],
  projection?: FrameProjection,
): void {
  if (!Number.isSafeInteger(revision) || revision < 0 || !reports.every(isDocumentProjectionReport)) return;
  const expected = projection ? new Set(projection.instanceOverrides.map((record) => record.id)) : new Set(canonicalOverrides.keys());
  if (reports.length !== expected.size || new Set(reports.map((report) => report.overrideId)).size !== reports.length
    || reports.some((report) => !expected.has(report.overrideId))) return;
  const existing = reportsByCanvasCard.get(cardId);
  if (existing && revision < existing.revision) return;
  const next = reports.map((report) => ({ ...report }));
  if (existing && existing.revision === revision && sameReports(existing.reports, next)) return;
  const current = getActiveDraftChanges();
  reportsByCanvasCard.set(cardId, { revision, reports: next, draftId: projection?.draftId ?? current.draftId, draftRevision: projection?.draftRevision ?? current.revision });
  notifyDiagnostics();
}

export function clearCanvasRenderedInstanceProjectionReports(cardId: string): void {
  if (!reportsByCanvasCard.delete(cardId)) return;
  notifyDiagnostics();
}

export function getRenderedInstanceChangeDiagnostics(overrideId: string): RenderedInstanceChangeDiagnostic[] {
  const diagnostics: RenderedInstanceChangeDiagnostic[] = [];
  const host = reportsByDocument.get(document)?.find((report) => report.overrideId === overrideId);
  if (host) diagnostics.push({ ...host, document: "Inspect" });
  for (const [cardId, entry] of reportsByCanvasCard) {
    if (entry.draftId !== getActiveDraftChanges().draftId || entry.draftRevision !== getDraftChanges(entry.draftId).revision) continue;
    const report = entry.reports.find((candidate) => candidate.overrideId === overrideId);
    if (report) diagnostics.push({ ...report, document: `Canvas ${cardId}` });
  }
  return diagnostics;
}

export function isDocumentProjectionReport(value: unknown): value is DocumentProjectionReport {
  if (!value || typeof value !== "object") return false;
  const report = value as Record<string, unknown>;
  return Object.keys(report).every((key) => key === "overrideId" || key === "status")
    && typeof report.overrideId === "string"
    && (report.status === "applied" || report.status === "missing"
      || report.status === "ambiguous" || report.status === "overridden");
}

export function resetRenderedInstanceState(): void {
  for (const state of documentStates.values()) state.observer?.disconnect();
  documentStates.clear();
  nextOverrideId = 1;
  transientTargets = new WeakMap();
  canonicalOverrides = new Map();
  reportsByDocument = new WeakMap();
  reportsByCanvasCard.clear();
  diagnosticRevision = 0;
}
