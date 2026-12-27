import type { TokenEntry } from "../../css/model/index.ts";
import { parseDataSrc } from "../selection/resolveSelection.ts";
import { appendChanges } from "../drafts/store.ts";
import type { ElementChangeRecord } from "../changes/types.ts";
import { canPlanBatchEditScopes, planBatchEditScopes, selectorForElement, sourceSiteSelector, type BatchScopeFields } from "../selection/editScope.ts";
import { variantScopeForElement } from "../shell/variantScopeState.ts";
import { getActiveStyleState, selectorForInteractionState } from "../shell/styleState.ts";
import { getStateStyleValue } from "../shell/stateValue.ts";
import { statesOverridingProperty } from "./resolution.ts";
import {
  boundRuntimeEvidence,
  isRuntimeCreatedElement,
  isRuntimeGeneratedSource,
  normalizeRuntimeTag,
  normalizeRuntimeText,
  runtimeDomPath,
} from "../runtime/staticHtmlRuntimeIdentity.ts";
import { targetElements, type EditTarget } from "../selection/editTarget.ts";
import { changeKey } from "../changes/model.ts";
import { isPageTarget, PAGE_TARGET_CID } from "../selection/pageTarget.ts";
import { inlineStyleSource } from "../styleEditors/inlineAuthored.ts";
import { isWrapperElement, wrapperEvidence } from "../changes/wrapperIdentity.ts";
import { trailEvidence } from "../runtime/componentTrail.ts";
import { getNudgeUiRuntimeConfig } from "../runtime/runtimeConfig.ts";
import { isComponentSheet } from "../selection/sourceSite.ts";
import { componentOfSheet } from "../../transport/routes.ts";

function elementCid(el: HTMLElement): string {
  return isPageTarget(el) ? PAGE_TARGET_CID : el.getAttribute("data-cid") ?? "";
}

/** A mark names the tag at a place in the code. In a component's own frame that can be a tag the component is made of. */
function componentAt(el: HTMLElement, file: string): string {
  const cid = elementCid(el);
  if (!isComponentSheet(el.ownerDocument)) return cid;
  const shown = componentOfSheet(new URL(el.ownerDocument.location.href));
  const written = getNudgeUiRuntimeConfig().componentContracts.filter((contract) => contract.file === file);
  return (written.find(({ name }) => name === cid) ?? written.find(({ componentId }) => componentId === shown))?.name ?? cid;
}

function boundedRenderedText(el: HTMLElement): string | null {
  return normalizeRuntimeText(el.textContent);
}

interface SourceFields {
  file: string;
  line: number;
  column: number;
  runtimeEvidence?: ElementChangeRecord["runtimeEvidence"];
  sourceEvidence?: ElementChangeRecord["sourceEvidence"];
}

function sourceFields(el: HTMLElement): SourceFields {
  // The page has no authored location; prompts route it to global styles by its cid.
  if (isPageTarget(el)) return { file: "", line: 0, column: 0 };
  // A wrapper has no source until the agent writes it; prompts describe its styles with its wrap.
  if (isWrapperElement(el)) return { file: "", line: 0, column: 0, runtimeEvidence: wrapperEvidence() };
  const src = el.getAttribute("data-src") ?? "";
  const parsed = parseDataSrc(src);
  const evidence = (reason: NonNullable<
    ElementChangeRecord["runtimeEvidence"]
  >["reason"]): ElementChangeRecord["runtimeEvidence"] => ({
    reason,
    tagName: normalizeRuntimeTag(el.tagName),
    text: boundedRenderedText(el),
    props: boundRuntimeEvidence(el.getAttribute("data-cprops")),
    ariaLabel: boundRuntimeEvidence(el.getAttribute("aria-label")),
    domPath: runtimeDomPath(el),
    elementId: boundRuntimeEvidence(el.id || null),
    ...trailEvidence(el),
  });
  if (isRuntimeCreatedElement(el) || isRuntimeGeneratedSource(src)) {
    return {
      file: "",
      line: 0,
      column: 0,
      runtimeEvidence: evidence("runtime-created"),
    };
  }
  if (!parsed) {
    // Unannotated authored markup (e.g. Astro degraded mode): prompts must report an unknown location, never a fabricated `file:0`.
    return {
      file: "",
      line: 0,
      column: 0,
      runtimeEvidence: evidence("unannotated"),
    };
  }
  return {
    file: parsed.file,
    line: parsed.line,
    column: parsed.column,
    sourceEvidence: {
      tagName: normalizeRuntimeTag(el.tagName),
      props: boundRuntimeEvidence(el.getAttribute("data-cprops")),
      text: boundedRenderedText(el),
      ariaLabel: boundRuntimeEvidence(el.getAttribute("aria-label")),
      domPath: runtimeDomPath(el),
      elementId: boundRuntimeEvidence(el.id || null),
    },
  };
}

export type { ChangeRecord } from "../changes/types.ts";
export { getPendingRules, getChangesList as getChangeRecords, clearActiveDraft as resetPendingRules } from "../drafts/store.ts";

export interface StyleEditMetadata {
  sourceProperty?: string;
  sourceAuthoredValue?: string;
}

export function canEditStyles(target: EditTarget): boolean {
  return canPlanBatchEditScopes(targetElements(target));
}

export function buildSelector(cid: string, src: string): string | null {
  return sourceSiteSelector(cid, src);
}

function variantFields(el: HTMLElement, plan: { scope?: string } | undefined): Pick<ElementChangeRecord, "variantScope"> {
  if (plan?.scope === "rendered-instance") return {};
  const variantScope = variantScopeForElement(el);
  return variantScope ? { variantScope } : {};
}

function preservedStateFields(
  el: HTMLElement,
  state: NonNullable<ElementChangeRecord["state"]>,
  property: string,
): Pick<ElementChangeRecord, "preservedStates"> {
  if (state !== "base" || isPageTarget(el)) return {};
  const preservedStates = statesOverridingProperty(el, property);
  return preservedStates.length > 0 ? { preservedStates } : {};
}

function inlineSourceFields(el: HTMLElement, property: string): Pick<ElementChangeRecord, "inlineSource"> {
  const inlineSource = isPageTarget(el) ? null : inlineStyleSource(el, property);
  return inlineSource ? { inlineSource } : {};
}

function stateFields(el: HTMLElement) {
  const state = getActiveStyleState();
  const selector = selectorForElement(el);
  return { state, selector: selector ? selectorForInteractionState(selector, state) : null };
}

export function swapToken(
  target: EditTarget,
  property: string,
  newToken: TokenEntry,
  oldToken: TokenEntry | null,
  metadata?: StyleEditMetadata,
): ElementChangeRecord | null {
  return swapTokens(target, [{ property, newToken, oldToken, metadata }])[0] ?? null;
}

export interface TokenSwap {
  property: string;
  newToken: TokenEntry;
  oldToken: TokenEntry | null;
  metadata?: StyleEditMetadata;
}

export function swapTokens(
  target: EditTarget,
  changes: readonly TokenSwap[],
): ElementChangeRecord[] {
  const elements = targetElements(target);
  const scopePlan = planBatchEditScopes(elements);
  if (!scopePlan) return [];
  const records: ElementChangeRecord[] = [];
  for (const el of elements) {
    for (const change of changes) {
      const cid = elementCid(el);
      const { selector, state } = stateFields(el);
      if (!selector) continue;
      const source = sourceFields(el);
      const record: ElementChangeRecord = {
        cid,
        file: source.file,
        line: source.line,
        column: source.column,
        selector,
        property: change.property,
        ...change.metadata,
        ...inlineSourceFields(el, change.property),
        oldToken: change.oldToken,
        newToken: change.newToken,
        source: { file: source.file, line: source.line, component: componentAt(el, source.file) },
        runtimeEvidence: source.runtimeEvidence,
        sourceEvidence: source.sourceEvidence,
        state,
        ...preservedStateFields(el, state, change.property),
        ...scopePlan.get(el),
        ...variantFields(el, scopePlan.get(el)),
      };
      records.push(record);
    }
  }
  appendChanges(records);
  return records;
}

export interface StyleDeclaration {
  property: string;
  value: string;
  oldRawValue?: string;
  /** Token the authored value referenced before this write, so a detach is not dropped as no change. */
  oldToken?: TokenEntry | null;
  metadata?: StyleEditMetadata;
}

export interface ElementStyleEdit {
  element: HTMLElement;
  declarations: readonly StyleDeclaration[];
}

function commitElementStyles(edits: readonly ElementStyleEdit[]): ElementChangeRecord[] {
  if (edits.every(({ declarations }) => declarations.length === 0)) return [];
  const elements = [...new Set(edits.map(({ element }) => element))];
  const scopePlan = planBatchEditScopes(elements);
  if (!scopePlan) return [];
  const records: ElementChangeRecord[] = [];
  for (const { element, declarations } of edits) {
    for (const declaration of declarations) {
      const record = buildStyleRecord(element, scopePlan, declaration);
      if (record) records.push(record);
    }
  }
  appendChanges(records);
  return records;
}

export function setStyle(target: EditTarget, property: string, value: string, metadata?: StyleEditMetadata): ElementChangeRecord | null {
  return setStyles(target, [{ property, value, metadata }])[0] ?? null;
}

export function detachToken(
  target: EditTarget,
  property: string,
  value: string,
  oldToken: TokenEntry,
  metadata?: StyleEditMetadata,
): ElementChangeRecord | null {
  return setStyles(target, [{ property, value, oldToken, metadata }])[0] ?? null;
}

export function setStyles(
  target: EditTarget,
  declarations: readonly StyleDeclaration[],
  metadata?: StyleEditMetadata,
): ElementChangeRecord[] {
  const normalizedDeclarations = declarations.map((declaration) => ({
    ...declaration,
    metadata: declaration.metadata ?? metadata,
  }));
  return commitElementStyles(targetElements(target).map((element) => ({
    element,
    declarations: normalizedDeclarations,
  })));
}

export function setElementStyles(edits: readonly ElementStyleEdit[]): ElementChangeRecord[] {
  return commitElementStyles(edits);
}

function buildStyleRecord(
  el: HTMLElement,
  scopePlan: ReadonlyMap<HTMLElement, BatchScopeFields>,
  { property, value, oldRawValue, oldToken = null, metadata }: StyleDeclaration,
): ElementChangeRecord | null {
  const cid = elementCid(el);
  const { selector, state } = stateFields(el);
  if (!selector) return null;
  const source = sourceFields(el);
  return {
    cid,
    file: source.file,
    line: source.line,
    column: source.column,
    selector,
    property,
    ...metadata,
    ...inlineSourceFields(el, property),
    oldToken,
    newToken: null,
    rawValue: value,
    oldRawValue: (oldRawValue ?? getStateStyleValue(el, property)) || undefined,
    source: { file: source.file, line: source.line, component: componentAt(el, source.file) },
    runtimeEvidence: source.runtimeEvidence,
    sourceEvidence: source.sourceEvidence,
    state,
    ...preservedStateFields(el, state, property),
    ...scopePlan.get(el),
    ...variantFields(el, scopePlan.get(el)),
  } satisfies ElementChangeRecord;
}

export function promoteToToken(
  el: EditTarget,
  property: string,
  newToken: TokenEntry,
  metadata?: StyleEditMetadata,
): ElementChangeRecord | null {
  return swapToken(el, property, newToken, null, metadata);
}
