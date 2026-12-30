import { describeVariantScope, variantScopeKey } from "../componentSemantics/variantMarkers.ts";
import { inlineSourceNote } from "./inlineSourceNote.ts";
import { isComponentChange, isElementChange, isTextContentChange, isTokenChange } from "../changes/types.ts";
import type {
  ChangeRecord,
  ComponentChangeRecord,
  ElementChangeRecord,
  TokenChangeRecord,
  TextContentChangeRecord,
} from "../changes/types.ts";
import type { InvocationRef, RenderedInstanceOverride, RenderedInstanceRef } from "../changes/editModel.ts";
import type { StructuralChange, StructuralWrap, WrappedElement } from "../changes/structuralTypes.ts";
import { isWrapperSource, WRAPPER_CID, wrapIdOfRef, wrapIdOfStyleChange } from "../changes/wrapperIdentity.ts";
import { canonicalizeChanges, tokenReference } from "../changes/model.ts";
import {
  boundRuntimeEvidence,
  isRuntimeGeneratedSource,
  normalizeRuntimeTag,
  normalizeRuntimeText,
} from "../runtime/staticHtmlRuntimeIdentity.ts";
import { packagePartOf } from "../runtime/packagePart.ts";
import { getSourceCoordinatePolicy, type SourceCoordinatePolicy } from "../runtime/runtimeConfig.ts";
import { DEFAULT_CUSTOM_INSTRUCTIONS } from "./promptSettings.ts";
import { stylingDialect } from "../../css/dialects/index.ts";
import { PROMPT_INTRO } from "./promptDocument.ts";

import { getCommentsForTarget, type ElementComment } from "../comments/store.ts";
import { documentTarget, isComponentsUrl } from "../drafts/model.ts";
import { componentOfSheet } from "../../transport/routes.ts";
import { isPageTargetCid } from "../selection/pageTarget.ts";

export interface FrameworkHints {
  framework?: string;
  stylingSystem?: string;
}

export const EMPTY_SENTINEL = "There are no changes to export yet. Make a change in the Nudge UI inspector first.";

const INDICATOR_RANK = ["source", "elementId", "text", "ariaLabel", "props", "domPath"] as const;
type Indicator = (typeof INDICATOR_RANK)[number];

interface TargetFacts {
  source?: string;
  elementId?: string;
  text?: string;
  ariaLabel?: string;
  props?: string;
  domPath?: string;
}

const MAX_INDICATORS = 2;

const INDICATOR_PHRASES = {
  source: (value: string) => `in ${value}`,
  elementId: (value: string) => `with the id ${quoted(value)}`,
  text: (value: string) => `that says ${quoted(value)}`,
  ariaLabel: (value: string) => `labeled ${quoted(value)}`,
  props: (value: string) => `with the props ${value}`,
  domPath: (value: string) => `located at ${value}`,
} satisfies Record<Indicator, (value: string) => string>;

type GroupScope = "default" | "one" | "all";

interface ElementGroup {
  key: string;
  cid: string;
  file: string;
  line: number;
  column: number;
  runtimeEvidence?: ElementChangeRecord["runtimeEvidence"];
  sourceEvidence?: ElementChangeRecord["sourceEvidence"];
  instanceOverride?: RenderedInstanceOverride;
  changes: ElementChangeRecord[];
}

interface PromptGroup {
  noun: string;
  scope: GroupScope;
  facts: TargetFacts;
  heading?: string;
  rendered?: number;
  ordinal?: number;
  intro: string[];
  lines: string[];
}

interface EvidenceFields {
  text?: string | null;
  props?: string | null;
  ariaLabel?: string | null;
  domPath?: string | null;
  elementId?: string | null;
}

const ELEMENT_NOUNS = new Map<string, string>([
  ["p", "paragraph"], ["button", "button"], ["a", "link"], ["img", "image"], ["input", "input"],
  ["textarea", "text area"], ["select", "dropdown"], ["form", "form"], ["nav", "navigation"], ["section", "section"],
]);

function nounFor(tag: string | undefined): string {
  const normalized = tag ? normalizeRuntimeTag(tag) : "";
  if (!normalized) return "element";
  if (/^h[1-6]$/.test(normalized)) return `${normalized} heading`;
  return ELEMENT_NOUNS.get(normalized) ?? `${normalized} element`;
}

/** What is at an element's position in the code can be the tag of a package's component, so the noun has to say that. */
function nounAt(cid: string, tag: string | undefined): string {
  const fromPackage = packagePartOf(cid);
  if (!fromPackage) return nounFor(tag);
  const component = `${fromPackage.component} component`;
  return fromPackage.part ? `${nounFor(tag)} inside the ${component}` : component;
}

/** Rendered copy is quoted and escaped so it stays on one line and cannot pass for prompt structure. */
function quoted(value: string): string {
  return JSON.stringify(value);
}

function singleLine(value: string | null | undefined): string | undefined {
  const line = value?.replace(/\s+/g, " ").trim();
  return line || undefined;
}

function evidenceFacts(evidence: EvidenceFields, source: string | null = null): TargetFacts {
  const facts: TargetFacts = {};
  const elementId = singleLine(boundRuntimeEvidence(evidence.elementId ?? null));
  const text = normalizeRuntimeText(evidence.text ?? null);
  const ariaLabel = singleLine(boundRuntimeEvidence(evidence.ariaLabel ?? null));
  const props = singleLine(boundRuntimeEvidence(evidence.props ?? null));
  const domPath = singleLine(evidence.domPath);
  if (source) facts.source = source;
  if (elementId) facts.elementId = elementId;
  if (text) facts.text = text;
  if (ariaLabel) facts.ariaLabel = ariaLabel;
  if (props && props !== `id:${elementId}`) facts.props = props;
  if (domPath) facts.domPath = domPath;
  return facts;
}

function addFacts(into: TargetFacts, from: TargetFacts): void {
  for (const kind of INDICATOR_RANK) {
    const value = from[kind];
    if (value !== undefined && into[kind] === undefined) into[kind] = value;
  }
}

function topIndicators(facts: TargetFacts, omit: readonly Indicator[] = [], limit = MAX_INDICATORS): Indicator[] {
  return INDICATOR_RANK.filter((kind) => facts[kind] !== undefined && !omit.includes(kind)).slice(0, limit);
}

function targetDetails(facts: TargetFacts, ordinal?: number): string[] {
  const kinds = topIndicators(facts);
  const details = kinds.map((kind) => INDICATOR_PHRASES[kind](facts[kind]!));
  if (ordinal !== undefined && kinds.every((kind) => kind === "source")) details.push(`(rendered instance ${ordinal + 1})`);
  return details;
}

function groupHeading(group: PromptGroup): string {
  if (group.heading) return group.heading;
  const { facts, noun } = group;
  if (group.scope === "all") {
    const [example] = topIndicators(facts, ["source", "elementId", "domPath"], 1);
    const notes = [
      example ? `for example, the one ${INDICATOR_PHRASES[example](facts[example]!)}` : null,
      group.rendered !== undefined ? `currently ${group.rendered} on the page` : null,
    ].filter((note) => note !== null);
    return `Every ${noun}${facts.source ? ` rendered from ${facts.source}` : ""}${notes.length > 0 ? ` (${notes.join("; ")})` : ""}:`;
  }
  const details = targetDetails(facts, group.ordinal);
  if (group.scope === "one") {
    return `Just this ${noun}${details.length > 0 ? `, the one ${details.join(" ")}` : ""}:`;
  }
  return `The ${[noun, ...details].join(" ")}:`;
}

function elementPromptKey(
  cid: string,
  src: string,
  scope: "source-site" | "rendered-instance",
  locator?: RenderedInstanceRef["locator"],
): string {
  if (!src || isRuntimeGeneratedSource(src)) return JSON.stringify(["runtime", cid]);
  return JSON.stringify([cid, src, scope, scope === "rendered-instance" ? [
    locator?.occurrence, locator?.props, locator?.ariaLabel ?? null, locator?.invocation?.callsiteId ?? null,
  ] : null]);
}

function refPromptKey(ref: RenderedInstanceRef): string {
  return elementPromptKey(ref.sourceSite.cid, ref.sourceSite.src, "rendered-instance", ref.locator);
}

const REACT_NATIVE_FRAMEWORK = "React Native";

/** The inspector reads react-native-web's CSS output; the source is React Native styles, which have no cascade or units. */
const REACT_NATIVE_STYLE_NOTE = "This is a React Native app, inspected on the web through react-native-web. The values "
  + "above are the CSS it rendered: please write them as React Native styles on the element's `style` prop or its "
  + "`StyleSheet` entry (camelCase keys, unitless numbers for pixel values, such as `paddingTop: 12`), not as CSS, "
  + "and keep them valid on iOS and Android.";

function renderPrompt(blocks: string[], customInstructions: string): string {
  const instructions = customInstructions.trim();
  return [PROMPT_INTRO, ...blocks, ...(instructions ? [instructions] : [])].join("\n\n");
}

function renderGroup(group: PromptGroup): string {
  return [groupHeading(group), ...group.intro, ...group.lines].join("\n");
}

function groupElementChanges(changes: ElementChangeRecord[]): ElementGroup[] {
  const map = new Map<string, ElementGroup>();
  for (const change of changes) {
    const instanceOverride = change.scope === "rendered-instance" ? change.instanceOverride : undefined;
    const key = [
      change.cid,
      change.file,
      change.line,
      change.selector,
      change.scope ?? "source-site",
      instanceOverride?.id ?? "",
      instanceOverride ? JSON.stringify(instanceOverride.target) : "",
      change.state ?? "base",
      variantScopeKey(change.variantScope),
    ].join("\u0000");
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        cid: change.cid,
        file: change.file,
        line: change.source.line || change.line,
        column: change.column ?? 0,
        runtimeEvidence: change.runtimeEvidence,
        sourceEvidence: change.sourceEvidence,
        instanceOverride,
        changes: [],
      };
      map.set(key, group);
    }
    group.changes.push(change);
  }
  return [...map.values()];
}

const STATE_LEADS = {
  base: "",
  hover: "On hover, ",
  active: "While pressed (:active), ",
  focus: "On focus, ",
  "focus-visible": "On keyboard focus (:focus-visible), ",
  disabled: "When disabled, ",
} satisfies Record<NonNullable<ElementChangeRecord["state"]>, string>;

function elementChangeLine(rec: ElementChangeRecord): string {
  const lead = STATE_LEADS[rec.state ?? "base"];
  const variant = rec.variantScope ? ` (only for ${describeVariantScope(rec.variantScope)})` : "";
  let change: string;
  if (rec.newToken && rec.oldToken) {
    change = `change ${rec.property} from the ${rec.oldToken.name} token to the ${rec.newToken.name} token`;
  } else if (rec.oldToken && rec.rawValue !== undefined) {
    change = `change ${rec.property} from the ${rec.oldToken.name} token to ${rec.rawValue}`;
  } else if (rec.newToken || rec.rawValue !== undefined) {
    const after = rec.newToken ? tokenReference(rec.newToken) : rec.rawValue;
    change = rec.oldRawValue !== undefined
      ? `change ${rec.property} from ${rec.oldRawValue} to ${after}`
      : `set ${rec.property} to ${after}`;
  } else {
    change = `update ${rec.property} (no value was recorded)`;
  }
  const sentence = `${lead}${change}${variant}.`;
  return `- ${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}`;
}

function sourceIntentLine(rec: ElementChangeRecord): string | null {
  if (!rec.sourceProperty || rec.sourceProperty === rec.property) return null;
  const authored = rec.sourceAuthoredValue ? `: ${rec.sourceAuthoredValue}` : "";
  return `  In the code this is written as ${rec.sourceProperty}${authored}. I previewed it using ${rec.property}.`;
}

function dialectSourceLine(rec: ElementChangeRecord): string | null {
  if (!rec.newToken) return null;
  const dialect = stylingDialect(rec.newToken.adapter);
  const after = dialect?.sourceForm?.(rec.newToken, rec.property);
  if (!dialect || !after) return null;
  const before = rec.oldToken && rec.oldToken.adapter === dialect.name
    ? dialect.sourceForm?.(rec.oldToken, rec.property)
    : null;
  return `  In ${dialect.label} this is the ${after} utility${before && before !== after ? `, in place of ${before}` : ""}.`;
}

function inlineSourceLine(rec: ElementChangeRecord): string | null {
  const note = inlineSourceNote(rec);
  return note ? `  ${note}` : null;
}

/** A component's own frame is not a page of the app, so it goes by the component's name. */
function placeOf(page: string): string {
  const component = isComponentsUrl(page) ? componentOfSheet(new URL(page, window.location.href)) : null;
  return component === null ? `page: ${page}` : `in the preview of the ${component.slice(component.lastIndexOf("#") + 1)} component`;
}

/** Names the page beside an edit that was made somewhere other than the page the prompt opens with. */
function withPage([line, ...notes]: [string, ...string[]], edit: { page?: string }, shown: string | undefined): string[] {
  if (shown === undefined || edit.page === undefined || edit.page === shown) return [line, ...notes];
  return [`${line.replace(/\.$/, "")} (${placeOf(edit.page)}).`, ...notes];
}

function elementChangeLines(rec: ElementChangeRecord): [string, ...string[]] {
  const notes = [sourceIntentLine(rec), inlineSourceLine(rec), dialectSourceLine(rec)];
  return [elementChangeLine(rec), ...notes.filter((line): line is string => line !== null)];
}

function tokenChangeLine(rec: TokenChangeRecord): string {
  const where = [rec.contextLabel, `${rec.file}:${rec.line}`].filter(Boolean).join(", ");
  return `- Change ${rec.tokenName} from ${rec.oldRawValue} to ${rec.rawValue} (in ${where}).`;
}

function propValue(value: ComponentChangeRecord["after"]): string {
  return typeof value === "string" ? quoted(value) : String(value);
}

function componentGuidance(rec: ComponentChangeRecord): string {
  switch (rec.authoredAs) {
    case "literal":
      return rec.property === "children" ? "it's plain text in the code, so just replace it" : "";
    case "default":
      return "it isn't set where this is used yet, so add it there";
    case "spread":
      return "it comes from a spread in the code, so keep that and update where it comes from";
    default:
      return "it's an expression in the code, so keep it and update its logic";
  }
}

function componentChangeLine(rec: ComponentChangeRecord): string {
  const from = rec.before.kind === "default" ? "its default" : propValue(rec.before.value);
  const guidance = componentGuidance(rec);
  return `- Change the ${rec.property} prop from ${from} to ${propValue(rec.after)}${guidance ? ` (${guidance})` : ""}.`;
}

function scopeFor(scope: "source-site" | "rendered-instance"): GroupScope {
  return scope === "rendered-instance" ? "one" : "all";
}

function textBindingLines(change: TextContentChangeRecord, sourceLocation: string | null): string[] {
  const evidence = change.evidence;
  if (!evidence) return [];
  const location = evidence.callsiteId === sourceLocation ? "" : `, set at ${siteLabel(evidence.callsiteId)}`;
  const count = evidence.mountedCount > 1 ? `; ${evidence.componentName} is rendered ${evidence.mountedCount} times` : "";
  return [`  This text comes from the ${evidence.property} prop of ${evidence.componentName}${location}${count}.`];
}

function elementEvidence(group: ElementGroup): EvidenceFields {
  return group.runtimeEvidence ?? group.sourceEvidence ?? group.instanceOverride?.target.locator ?? {};
}

function selectedStyleGroupKey(group: ElementGroup): string {
  const requests = group.changes.map((change) => JSON.stringify([change.page ?? null, elementChangeLines(change)])).sort();
  return JSON.stringify(["selected-styles", requests]);
}

function selectedItemLine(group: ElementGroup, sourceLocation: string | null, sharedSource: boolean): string {
  const facts = evidenceFacts(elementEvidence(group), sourceLocation);
  const kinds = topIndicators(facts, [], sharedSource ? 1 : MAX_INDICATORS);
  const details = kinds.length > 0
    ? `the one ${kinds.map((kind) => INDICATOR_PHRASES[kind](facts[kind]!)).join(" ")}`
    : "one with no distinguishing details";
  const invocation = group.instanceOverride?.target.locator.invocation;
  return `  - ${details}${invocation ? ` (component used at ${siteLabel(invocation.callsiteId)})` : ""}`;
}

function hasExactAuthoredCoordinates(
  policy: SourceCoordinatePolicy | null,
  cid: string | undefined,
  file: string,
): boolean {
  if (policy === null) return true;
  if (cid !== undefined && policy.exactCidPrefixes.some((prefix) => cid.startsWith(prefix))) {
    return true;
  }
  return policy.exactFileExtensions.some((extension) => file.endsWith(extension));
}

function formatSourceLocation(
  policy: SourceCoordinatePolicy | null,
  source: { cid?: string; file: string; line: number; column: number },
): string {
  if (source.line === 0) return source.file;
  if (hasExactAuthoredCoordinates(policy, source.cid, source.file) && source.column > 0) {
    return `${source.file}:${source.line}:${source.column}`;
  }
  return `${source.file}:${source.line}`;
}

/** An element that left its file keeps only the file; see `LOST_LINE` in the compiler's site moves. */
function siteLabel(site: string): string {
  return site.replace(/:0:\d+$/, "");
}

function isAuthoredSource(src: string): boolean {
  return src !== "" && !isRuntimeGeneratedSource(src) && !isWrapperSource(src);
}

type WrapNames = ReadonlyMap<string, string>;

const UNKNOWN_WRAPPER = "the new wrapper";

function wrapNamesFor(wraps: readonly StructuralWrap[]): Map<string, string> {
  return new Map(wraps.map((wrap, index) => [wrap.id, wraps.length === 1 ? "the new wrapper" : `new wrapper ${index + 1}`]));
}

function wrapHeading(name: string): string {
  return name === "the new wrapper" ? "A new wrapper:" : `${name.charAt(0).toUpperCase()}${name.slice(1)}:`;
}

function wrapperName(ref: RenderedInstanceRef, names: WrapNames): string | null {
  const wrapId = wrapIdOfRef(ref);
  return wrapId === null ? null : names.get(wrapId) ?? UNKNOWN_WRAPPER;
}

function refFacts(ref: RenderedInstanceRef): TargetFacts {
  return evidenceFacts(ref.locator, isAuthoredSource(ref.sourceSite.src) ? siteLabel(ref.sourceSite.src) : null);
}

function refDescription(ref: RenderedInstanceRef, names: WrapNames = new Map()): string {
  return wrapperName(ref, names)
    ?? `the ${[nounAt(ref.sourceSite.cid, ref.locator.tagName), ...targetDetails(refFacts(ref), ref.locator.occurrence)].join(" ")}`;
}

function containerDescription(ref: RenderedInstanceRef, childrenOf?: InvocationRef, names: WrapNames = new Map()): string {
  const wrapper = wrapperName(ref, names);
  if (wrapper) return wrapper;
  if (childrenOf) return `the children of the <${childrenOf.componentName}> at ${siteLabel(childrenOf.callsiteId)}`;
  return isAuthoredSource(ref.sourceSite.src) ? `${ref.sourceSite.cid} (${siteLabel(ref.sourceSite.src)})` : refDescription(ref, names);
}

const SITE_PATTERN = /^(.*):(\d+):(\d+)$/;

function siteFile(site: string | undefined): string | null {
  return site && isAuthoredSource(site) ? SITE_PATTERN.exec(site)?.[1] ?? null : null;
}

function wrappedElementDescription(element: WrappedElement, contextFile: string | null, names: WrapNames): string {
  const wrapper = wrapperName(element.target, names);
  if (wrapper) return wrapper;
  const site = element.site ? SITE_PATTERN.exec(element.site) : null;
  if (!element.site || !site) return refDescription(element.target, names);
  return `the <${element.name}> at ${site[1] === contextFile && site[2] !== "0" ? `line ${site[2]}` : siteLabel(element.site)}`;
}

function wrapParentDescription(change: StructuralWrap, names: WrapNames): string {
  const wrapper = wrapperName(change.parent, names);
  if (wrapper) return wrapper;
  if (change.childrenOf) return `the children of the <${change.childrenOf.componentName}> at ${siteLabel(change.childrenOf.callsiteId)}`;
  return isAuthoredSource(change.parent.sourceSite.src)
    ? `the <${change.parentTag}> (${siteLabel(change.parent.sourceSite.src)})`
    : refDescription(change.parent, names);
}

function wrapLine(change: StructuralWrap, names: WrapNames): string {
  const contextFile = siteFile(change.childrenOf?.callsiteId ?? change.parent.sourceSite.src);
  const describe = (element: WrappedElement) => wrappedElementDescription(element, contextFile, names);
  const first = change.targets[0]!;
  const last = change.targets.at(-1)!;
  const count = change.targets.length;
  const range = count === 1
    ? describe(first)
    : `${describe(first)} through ${describe(last)}${count > 2 ? ` (${count} elements)` : ""}`;
  return `- Wrap ${range} in a new wrapper, inside ${wrapParentDescription(change, names)}.`;
}

const SHORTHANDS: readonly (readonly [string, readonly string[]])[] = [
  ["gap", ["row-gap", "column-gap"]],
  ["padding", ["padding-top", "padding-right", "padding-bottom", "padding-left"]],
  ["margin", ["margin-top", "margin-right", "margin-bottom", "margin-left"]],
];

function foldDeclarations(declarations: ReadonlyMap<string, string>): [string, string][] {
  let entries = [...declarations];
  for (const [shorthand, longhands] of SHORTHANDS) {
    const values = longhands.map((property) => declarations.get(property));
    const value = values[0];
    if (declarations.has(shorthand) || value === undefined || values.some((candidate) => candidate !== value)) continue;
    const first = entries.findIndex(([property]) => longhands.includes(property));
    entries = entries.flatMap((entry, index): [string, string][] => {
      if (index === first) return [[shorthand, value]];
      return longhands.includes(entry[0]) ? [] : [entry];
    });
  }
  return entries;
}

function wrapperStyleLines(name: string, records: readonly ElementChangeRecord[]): string[] {
  const byState = new Map<NonNullable<ElementChangeRecord["state"]>, Map<string, string>>();
  const notes: string[] = [];
  for (const record of records) {
    const state = record.state ?? "base";
    const value = record.newToken ? tokenReference(record.newToken) : record.rawValue;
    if (value === undefined) continue;
    const declarations = byState.get(state) ?? new Map<string, string>();
    declarations.set(record.property, value);
    byState.set(state, declarations);
    const dialect = dialectSourceLine(record);
    if (dialect) notes.push(dialect);
  }
  const lines: string[] = [];
  for (const [state, declarations] of byState) {
    const list = foldDeclarations(declarations).map(([property, value]) => `${property}: ${value}`).join("; ");
    const sentence = state === "base" ? `Style ${name}: ${list}.` : `${STATE_LEADS[state]}style ${name}: ${list}.`;
    lines.push(`- ${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}`);
  }
  return [...lines, ...notes];
}

function structuralParentIdentityKey(ref: RenderedInstanceRef): string {
  const { sourceSite, locator } = ref;
  return JSON.stringify([
    sourceSite.cid,
    sourceSite.src,
    locator.occurrence,
    locator.props,
    locator.ariaLabel ?? null,
  ]);
}

function structuralChangeLine(change: Exclude<StructuralChange, StructuralWrap>, names: WrapNames): string {
  if (change.kind === "unwrap") {
    const count = change.children.length;
    const parent = wrapperName(change.parent, names)
      ?? (isAuthoredSource(change.parent.sourceSite.src) ? `the <${change.parentTag}> (${siteLabel(change.parent.sourceSite.src)})` : refDescription(change.parent, names));
    return `- Remove it but keep what's inside: ${count === 1 ? "the element it holds takes" : `the ${count} elements it holds take`} its place, directly inside ${parent}.`;
  }
  if (change.kind === "delete") {
    const invocation = change.target.locator.invocation;
    return invocation
      ? `- Remove it from the source by deleting the <${invocation.componentName}> at ${siteLabel(invocation.callsiteId)}, but keep the other <${invocation.componentName}> usages.`
      : "- Remove it from the source.";
  }
  const before = change.destination.before;
  const destinationParent = containerDescription(change.destination.parent, change.destination.childrenOf, names);
  if (structuralParentIdentityKey(change.source.parent) !== structuralParentIdentityKey(change.destination.parent)) {
    const sourceParent = containerDescription(change.source.parent, change.source.childrenOf, names);
    return before
      ? `- Move it from ${sourceParent} into ${destinationParent}, before ${refDescription(before, names)}.`
      : `- Move it from ${sourceParent} into ${destinationParent}, at the end.`;
  }
  return before
    ? `- Move it before ${refDescription(before, names)}, inside ${destinationParent}.`
    : `- Move it to the end of ${destinationParent}.`;
}

function renderedInstanceKey(ref: RenderedInstanceRef): string {
  const { sourceSite, locator } = ref;
  return JSON.stringify([
    sourceSite.cid,
    sourceSite.src,
    locator.props,
    locator.text,
    locator.ariaLabel ?? null,
    locator.invocation?.callsiteId ?? null,
    locator.callsites ?? null,
  ]);
}

function canonicalizeStructuralChanges(changes: readonly StructuralChange[]): StructuralChange[] {
  const historyByTarget = new Map<string, { changes: StructuralChange[]; lastIndex: number }>();

  changes.forEach((change, index) => {
    const targetKey = change.kind === "wrap" ? JSON.stringify(["wrap", change.id]) : renderedInstanceKey(change.target);
    const history = historyByTarget.get(targetKey) ?? { changes: [], lastIndex: index };
    history.changes.push(change);
    history.lastIndex = index;
    historyByTarget.set(targetKey, history);

  });

  const canonical: StructuralChange[] = [];
  const histories = [...historyByTarget.entries()]
    .sort(([, a], [, b]) => a.lastIndex - b.lastIndex);
  for (const [targetKey, history] of histories) {
    const latest = history.changes.at(-1)!;
    if (latest.kind === "delete" || latest.kind === "wrap" || latest.kind === "unwrap") {
      canonical.push(latest);
      continue;
    }
    const moves = history.changes.filter((change): change is Extract<StructuralChange, { kind: "move" }> =>
      change.kind === "move");
    const first = moves[0];
    const onlyTargetMoves = changes.every((candidate) => candidate.kind === "move"
      && renderedInstanceKey(candidate.target) === targetKey);
    const returnedToStart = moves.length > 1
      && onlyTargetMoves
      && first
      && structuralParentIdentityKey(first.source.parent) === structuralParentIdentityKey(latest.destination.parent)
      && first.presentation.fromIndex === latest.presentation.toIndex;
    if (returnedToStart) continue;

    if (first && first !== latest && latest.kind === "move") {
      canonical.push({
        ...latest,
        source: first.source,
        presentation: {
          ...latest.presentation,
          sourceParentTag: first.presentation.sourceParentTag,
          fromIndex: first.presentation.fromIndex,
        },
      });
    } else {
      canonical.push(latest);
    }
  }
  return canonical;
}

export function countPromptChanges(changes: readonly ChangeRecord[], structuralChanges: readonly StructuralChange[] = []): number {
  return canonicalizeChanges([...changes]).length + canonicalizeStructuralChanges(structuralChanges).length;
}

export function generatePrompt(
  changes: ChangeRecord[],
  frameworkHints?: FrameworkHints,
  structuralChanges: readonly StructuralChange[] = [],
  customInstructions: string = DEFAULT_CUSTOM_INSTRUCTIONS,
  comments: readonly ElementComment[] = getCommentsForTarget(documentTarget(window.location.href)),
  shownPage?: string,
): string {
  const deduplicated = canonicalizeChanges(changes);
  const structuralIntent = canonicalizeStructuralChanges(structuralChanges);
  if (deduplicated.length === 0 && structuralIntent.length === 0 && comments.length === 0) return EMPTY_SENTINEL;

  const tokenChanges = deduplicated.filter(isTokenChange);
  const componentChanges = deduplicated.filter(isComponentChange);
  const textChanges = deduplicated.filter(isTextContentChange);
  const wraps = structuralIntent.filter((change): change is StructuralWrap => change.kind === "wrap");
  const wrapNames = wrapNamesFor(wraps);
  const wrapperStyles = new Map<string, ElementChangeRecord[]>();
  const elementChanges = deduplicated.filter(isElementChange).filter((change) => {
    const wrapId = wrapIdOfStyleChange(change);
    if (wrapId === null || !wrapNames.has(wrapId)) return true;
    wrapperStyles.set(wrapId, [...wrapperStyles.get(wrapId) ?? [], change]);
    return false;
  });
  const elementGroups = groupElementChanges(elementChanges);
  const coordinatePolicy = getSourceCoordinatePolicy();
  const blocks: string[] = [];

  if (tokenChanges.length > 0) {
    blocks.push(["Site-wide design tokens:", ...tokenChanges.flatMap((change) => withPage([tokenChangeLine(change)], change, shownPage))].join("\n"));
  }

  const groups = new Map<string, PromptGroup>();
  function groupFor(key: string, tag?: string, cid = ""): PromptGroup {
    let group = groups.get(key);
    if (!group) {
      group = { noun: "element", scope: "default", facts: {}, intro: [], lines: [] };
      groups.set(key, group);
    }
    if (tag || packagePartOf(cid)) group.noun = nounAt(cid, tag);
    return group;
  }
  function scopeGroup(group: PromptGroup, scope: GroupScope): void {
    if (group.scope === "default") group.scope = scope;
  }

  for (const change of componentChanges) {
    const target = change.target;
    const evidence = change.evidence;
    const scope = change.scope ?? "source-site";
    const key = JSON.stringify(["component", target.callsiteId, scope, scope === "rendered-instance"
      ? [evidence?.occurrence, evidence?.props, evidence?.ariaLabel] : null]);
    const group = groupFor(key);
    group.noun = `${target.componentName} component`;
    scopeGroup(group, scopeFor(scope));
    addFacts(group.facts, { source: formatSourceLocation(coordinatePolicy, target) });
    if (evidence) {
      group.rendered = evidence.mountedCount;
      addFacts(group.facts, evidenceFacts({ props: evidence.props, ariaLabel: evidence.ariaLabel, text: evidence.beforeText }));
    }
    group.lines.push(...withPage([componentChangeLine(change)], change, shownPage));
  }

  const selectedSets = new Map<string, ElementGroup[]>();
  for (const element of elementGroups) {
    if (isPageTargetCid(element.cid)) continue;
    if (!element.instanceOverride && element.changes[0]?.sourceInstanceCount !== 1) continue;
    const key = selectedStyleGroupKey(element);
    const selected = selectedSets.get(key) ?? [];
    selected.push(element);
    selectedSets.set(key, selected);
  }
  const exportedSets = new Set<string>();

  for (const element of elementGroups) {
    if (isPageTargetCid(element.cid)) {
      const group = groupFor(element.key, "body");
      group.heading = "The whole page (its body element):";
      group.intro = ["These are page-wide styles that everything inherits, so please change the global stylesheet or root layout that styles the body, not a single component."];
      for (const change of element.changes) {
        group.lines.push(...withPage(elementChangeLines(change), change, shownPage));
      }
      continue;
    }
    const first = element.changes[0]!;
    const runtimeCreated = !!element.runtimeEvidence || !element.file || isRuntimeGeneratedSource(element.file);
    const src = runtimeCreated ? "" : `${element.file}:${element.line}:${element.column}`;
    const key = element.instanceOverride ? refPromptKey(element.instanceOverride.target)
      : (first.scope === "rendered-instance" && !runtimeCreated) || element.cid === WRAPPER_CID ? `style:${element.key}`
        : elementPromptKey(element.cid, src, "source-site");
    const tag = element.runtimeEvidence?.tagName ?? element.sourceEvidence?.tagName;
    const selectedKey = selectedStyleGroupKey(element);
    const selected = element.instanceOverride || first.sourceInstanceCount === 1 ? selectedSets.get(selectedKey) ?? [] : [];
    if (selected.length > 1) {
      if (exportedSets.has(selectedKey)) continue;
      exportedSets.add(selectedKey);
      const tags = new Set(selected.map((item) => item.runtimeEvidence?.tagName ?? item.sourceEvidence?.tagName));
      const group = groupFor(selectedKey);
      const locations = selected.map((item) => !item.runtimeEvidence && item.file && !isRuntimeGeneratedSource(item.file)
        ? formatSourceLocation(coordinatePolicy, item) : null);
      const sharedLocation = new Set(locations).size === 1 ? locations[0] ?? null : null;
      group.heading = `These ${selected.length} ${tags.size === 1 ? nounFor(tag) : "element"}s${sharedLocation ? `, ${selected.length === 2 ? "both" : "all"} in ${sharedLocation}` : ""}:`;
      group.intro = [
        ...selected.map((item, index) => selectedItemLine(item, sharedLocation ? null : locations[index] ?? null, sharedLocation !== null)),
        "Make these changes to each of them:",
      ];
      for (const change of element.changes) {
        group.lines.push(...withPage(elementChangeLines(change), change, shownPage));
      }
      continue;
    }
    const linked = !element.instanceOverride && !runtimeCreated && first.scope !== "rendered-instance"
      && (element.changes.some((change) => (change.sourceInstanceCount ?? 1) > 1)
        || first.scope === "source-site" && first.sourceInstanceCount === undefined);
    const group = groupFor(key, tag, element.cid);
    if (linked) scopeGroup(group, "all");
    else if (element.instanceOverride) scopeGroup(group, "one");
    if (!runtimeCreated) addFacts(group.facts, { source: formatSourceLocation(coordinatePolicy, element) });
    addFacts(group.facts, evidenceFacts(elementEvidence(element)));
    for (const change of element.changes) {
      group.lines.push(...withPage(elementChangeLines(change), change, shownPage));
    }
  }

  for (const change of textChanges) {
    const target = change.target;
    const runtimeCreated = !target.sourceSite.src || isRuntimeGeneratedSource(target.sourceSite.src);
    const scope = change.scope ?? "rendered-instance";
    const key = elementPromptKey(target.sourceSite.cid, target.sourceSite.src, scope, {
      kind: "evidence", occurrence: target.occurrence, props: target.props, text: target.beforeText, ariaLabel: target.ariaLabel,
    });
    const group = groupFor(key, target.tagName, target.sourceSite.cid);
    const sourceLocation = runtimeCreated ? null : formatSourceLocation(coordinatePolicy, {
      cid: target.sourceSite.cid, ...change.source,
    });
    if (change.scope) scopeGroup(group, scopeFor(change.scope));
    addFacts(group.facts, evidenceFacts({ ...target, text: target.beforeText }, sourceLocation));
    group.lines.push(...withPage([`- Change the text from ${quoted(change.before)} to ${quoted(change.after)}.`], change, shownPage));
    if (change.authoredAs === "expression") group.lines.push("  It's an expression in the code, so keep it and update its logic.");
    group.lines.push(...textBindingLines(change, sourceLocation));
  }

  const wrapGroupKey = (wrapId: string) => JSON.stringify(["wrap", wrapId]);
  for (const change of structuralIntent) {
    if (change.kind === "wrap") {
      const name = wrapNames.get(change.id)!;
      const group = groupFor(wrapGroupKey(change.id));
      group.heading = wrapHeading(name);
      group.lines.push(...withPage([wrapLine(change, wrapNames)], change, shownPage));
      group.lines.push(...wrapperStyleLines(name, wrapperStyles.get(change.id) ?? []));
      continue;
    }
    const ref = change.target;
    const wrapId = wrapIdOfRef(ref);
    if (wrapId !== null && wrapNames.has(wrapId)) {
      groupFor(wrapGroupKey(wrapId)).lines.push(...withPage([structuralChangeLine(change, wrapNames)], change, shownPage));
      continue;
    }
    const group = groupFor(refPromptKey(ref), change.kind === "unwrap" ? change.targetTag : ref.locator.tagName, ref.sourceSite.cid);
    addFacts(group.facts, refFacts(ref));
    group.ordinal ??= ref.locator.occurrence;
    group.lines.push(...withPage([structuralChangeLine(change, wrapNames)], change, shownPage));
  }

  for (const comment of comments) {
    const ref = comment.target;
    const commentWrapId = wrapIdOfRef(ref);
    if (commentWrapId !== null && wrapNames.has(commentWrapId)) {
      groupFor(wrapGroupKey(commentWrapId)).lines.push(`- My note on it (${placeOf(comment.route)}): ${quoted(comment.note)}`);
      continue;
    }
    const group = groupFor(refPromptKey(ref), comment.tag, ref.sourceSite.cid);
    let source: string | null = null;
    if (isAuthoredSource(ref.sourceSite.src)) {
      const parsed = /^(.*):(\d+):(\d+)$/.exec(ref.sourceSite.src);
      source = parsed ? formatSourceLocation(coordinatePolicy, {
        cid: ref.sourceSite.cid, file: parsed[1]!, line: Number(parsed[2]), column: Number(parsed[3]),
      }) : ref.sourceSite.src;
    }
    addFacts(group.facts, evidenceFacts(ref.locator, source));
    group.lines.push(`- My note on it (${placeOf(comment.route)}): ${quoted(comment.note)}`);
  }

  for (const group of groups.values()) blocks.push(renderGroup(group));
  if (frameworkHints?.framework === REACT_NATIVE_FRAMEWORK && elementGroups.length > 0) blocks.push(REACT_NATIVE_STYLE_NOTE);

  return renderPrompt(blocks, customInstructions);
}
