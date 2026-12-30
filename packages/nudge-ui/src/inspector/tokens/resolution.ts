import { STYLING_DIALECTS } from "../../css/dialects/index.ts";
import type { InteractionState } from "../shell/styleState.ts";
import { getElementComputedStyle } from "../runtime/domRealm.ts";
import { createContainerQueryEvaluator, type ContainerQueryEvaluator, type ContainerQueryPair } from "./resolution/containerQueryEvaluator.ts";
import {
  collectRules as collectCssomRules,
  documentRevisions as getDocumentRevisions,
  registerResolutionLineage,
} from "./resolution/cssomCollector.ts";
import { createRuleMatcher, getAvailableInteractionStates, isStateBranch, matchRuleForElement, prewarmRuleMatching, type ElementMatch, type RuleMatcher } from "./resolution/ruleMatching.ts";
import { compareAuthorCascade } from "./resolution/cascade.ts";
import { contextFreePaintedValue } from "./resolution/paintedValueProbe.ts";
import type {
  AtRuleCandidate,
  AtRuleContext,
  BorderStructure,
  ColorOpacity,
  ColorValueFacts,
  EditCapability,
  MatchedRule,
  OpacityValue,
  ResolvedProperty,
  StyleDeclaration,
  TokenReference,
  TokenTable,
  ValueModifier,
} from "../../css/model/index.ts";
import {
  interpretValue,
  normalizeOpacityPercent,
  type Directionality,
  type InterpretedValueField,
} from "../../css/value-semantics/index.ts";
import { createInspectorValueContext, inspectorTokenOrigin, localValuesOf } from "./valueSemanticsAdapter.ts";

export { getAvailableInteractionStates, resetSourceSiteMatchCache, sourceSiteMatchCacheSize } from "./resolution/ruleMatching.ts";
export { buildTokenTable, getAvailableTokenEntriesForElement, getAvailableTokenCatalog } from "./tokenAvailability.ts";
export { invalidateStyleResolutionCache } from "./resolution/cssomCollector.ts";

export function prewarmCssomRuleSnapshot(doc: Document): void {
  prewarmRuleMatching(collectCssomRules(doc).rules);
}

const MAX_PROPERTIES = 100;
const EMPTY_LOCAL_ALIASES: ReadonlyMap<string, string> = new Map();

function canBecomeNumeric(value: string): boolean {
  const v = value.trim();
  if (/\b(?:min|max|clamp|env|anchor-size)\s*\(/i.test(v)) return false;
  const m = /^calc\s*\(/i.exec(v);
  if (!m) return false;
  const inner = v.slice(m[0].length, -1).trim();
  const withoutVars = inner.replace(/var\([^)]+\)/g, "");
  return !/\b\d+(?:\.\d+)?(?:%|vw|vh|vmin|vmax|dvw|dvh|sv[lw]h|lv[lw]h|[ce]m|ex|ch)\b/i.test(withoutVars);
}

interface PaintedCheck {
  el: HTMLElement;
  row: ResolvedProperty;
  painted: string;
}

// A refresh resolves the same ancestor declarations in several passes; a microtask bounds how long an answer is trusted.
let probeResults = new WeakMap<HTMLElement, Map<string, string>>();
let probeResultsExpire = false;

function probeKey(row: ResolvedProperty): string {
  return `${row.property}\u0000${row.declaredValue}`;
}

function rememberProbeResults(): void {
  if (probeResultsExpire) return;
  probeResultsExpire = true;
  queueMicrotask(() => {
    probeResults = new WeakMap();
    probeResultsExpire = false;
  });
}

/** Checks declared var() values paint as given; probes are appended together because each read restyles the page. */
function candidatesMatchPainted(checks: readonly PaintedCheck[]): boolean[] {
  rememberProbeResults();
  const eligible = checks.map(({ row }) => Boolean(row.tokenName) && /^var\(\s*--[\w-]+\s*\)$/.test(row.declaredValue));
  const requests = new Map<HTMLElement, Map<string, ResolvedProperty>>();
  checks.forEach(({ el, row }, index) => {
    const key = probeKey(row);
    if (!eligible[index] || probeResults.get(el)?.has(key)) return;
    const byKey = requests.get(el) ?? new Map<string, ResolvedProperty>();
    byKey.set(key, row);
    requests.set(el, byKey);
  });

  const probes: Array<{ el: HTMLElement; row: ResolvedProperty; probe: HTMLElement }> = [];
  for (const [el, byKey] of requests) {
    const doc = el.ownerDocument;
    for (const row of byKey.values()) {
      const contextFree = contextFreePaintedValue(el, row.property, row.declaredValue);
      if (contextFree !== null) {
        const results = probeResults.get(el) ?? new Map<string, string>();
        results.set(probeKey(row), contextFree);
        probeResults.set(el, results);
        continue;
      }
      const probe = doc.createElement(el.tagName.toLowerCase());
      probe.setAttribute("data-nudge-ui", "attribution-probe");
      probe.style.setProperty(row.property, row.declaredValue, "important");
      probe.style.setProperty("position", "fixed", "important");
      probe.style.setProperty("visibility", "hidden", "important");
      // Appending leaves the element's following siblings untouched; inserting beside the element restyles whatever sibling and `:has()` selectors reach.
      el.parentElement?.appendChild(probe);
      if (!probe.isConnected) doc.body.appendChild(probe);
      probes.push({ el, row, probe });
    }
  }
  for (const { el, row, probe } of probes) {
    const normalized = getElementComputedStyle(probe).getPropertyValue(row.property).trim();
    const results = probeResults.get(el) ?? new Map<string, string>();
    results.set(probeKey(row), normalized);
    probeResults.set(el, results);
  }
  for (const { probe } of probes) probe.remove();

  return checks.map(({ el, row, painted }, index) => eligible[index]! && probeResults.get(el)?.get(probeKey(row)) === painted.trim());
}

function resolveTokenValue(
  value: string,
  tokenTable: TokenTable,
  localAliases: ReadonlyMap<string, string> = EMPTY_LOCAL_ALIASES,
): InterpretedValueField {
  return interpretValue("--nudge-ui-token", value, createInspectorValueContext(tokenTable, localAliases))[0]!;
}

function directionalityFromComputed(el: HTMLElement, computed: CSSStyleDeclaration): Directionality {
  return {
    direction: computed?.direction || el?.dir || "ltr",
    writingMode: computed?.getPropertyValue("writing-mode").trim() || "horizontal-tb",
  };
}

function elementDirectionality(el: HTMLElement): Directionality {
  return directionalityFromComputed(el, getElementComputedStyle(el));
}

function isLogicalBoxProperty(property: string): boolean {
  return /^(?:margin|padding|inset)-(?:inline|block)(?:-(?:start|end))?$/i.test(property);
}

interface ResolvedDeclaration {
  property: string;
  declaredValue: string;
  sourceProperty?: string;
  tokenName: string | null;
  resolvedValue: string;
  important?: boolean;
  tokens: TokenReference[];
  opacity?: ColorOpacity;
  propertyOpacity?: OpacityValue;
  color?: ColorValueFacts;
  modifiers: ValueModifier[];
  capability: EditCapability;
  resolvedTokenValue: string;
  diagnostic?: string;
  structure?: BorderStructure;
}

function resolveDeclaration(
  declaration: StyleDeclaration,
  tokenTable: TokenTable,
  localAliases: ReadonlyMap<string, string> = EMPTY_LOCAL_ALIASES,
  directionality?: Directionality,
): ResolvedDeclaration[] {
  const fields = interpretValue(
    declaration.property,
    declaration.value,
    createInspectorValueContext(tokenTable, localAliases, directionality),
  );
  return fields.map((field) => ({
    property: field.property,
    declaredValue: field.declaredValue,
    sourceProperty: field.sourceProperty,
    tokenName: field.tokenName,
    resolvedValue: field.resolvedValue,
    important: declaration.important,
    tokens: field.tokens,
    opacity: field.opacity,
    propertyOpacity: field.propertyOpacity,
    color: field.color,
    modifiers: field.modifiers,
    capability: field.capability,
    resolvedTokenValue: field.resolvedValue,
    ...(field.structure ? { structure: field.structure } : {}),
    ...(field.diagnostic ? { diagnostic: field.diagnostic } : {}),
  }));
}

function hydratePropertyOpacity(row: ResolvedProperty, computedValue: string): void {
  if (row.property.toLowerCase() !== "opacity") return;
  const value = normalizeOpacityPercent(computedValue);
  if (value === null) return;
  const existing = row.propertyOpacity;
  const token = existing?.token
    ?? (row.tokenName ? row.tokens?.find((reference) => reference.name === row.tokenName) : undefined);
  row.propertyOpacity = {
    value,
    authoredValue: existing?.authoredValue ?? row.authored ?? row.declaredValue,
    tokenName: existing?.tokenName ?? row.tokenName,
    ...(token ? { token } : {}),
    editable: existing?.editable ?? false,
  };
}

function hydratePropertyOpacityRows(rows: ResolvedProperty[], computed: CSSStyleDeclaration): void {
  for (const row of rows) hydratePropertyOpacity(row, computed.getPropertyValue(row.property));
}

function capabilityFor(property: string, value: string, tokenTable: TokenTable): EditCapability {
  return interpretValue(property, value, createInspectorValueContext(tokenTable))[0]!.capability;
}

interface LocalAliasCandidate {
  value: string;
  important?: boolean;
  inline?: boolean;
  layer?: string;
  layerOrder?: number;
  specificity: number;
  sourceOrder: number;
}

function atRulesApplyToElement(
  el: HTMLElement,
  atRules: readonly AtRuleContext[] | undefined,
  evaluator: ContainerQueryEvaluator,
): boolean {
  const view = el.ownerDocument.defaultView;
  if ((atRules ?? []).some((rule) => rule.kind === "supports" && !view?.CSS?.supports(rule.params))) return false;
  const conditions = (atRules ?? []).filter((rule) => rule.kind === "container").map((rule) => rule.params);
  return conditions.length === 0 || evaluator.matches(el, conditions);
}

function collectLocalAliases(
  el: HTMLElement,
  rules: MatchedRule[],
): ReadonlyMap<string, string> {
  // Custom properties inherit independently, so each ancestor resolves its own winner and the nearest declaration wins.
  const lineage: HTMLElement[] = [];
  let current: HTMLElement | null = el;
  while (current) {
    lineage.push(current);
    current = current.parentElement;
  }

  const aliases = new Map<string, string>();
  for (const element of lineage.reverse()) {
    const ruleApplies = makeRuleApplies(element);
    const candidates = new Map<string, LocalAliasCandidate>();
    rules.forEach((rule, index) => {
      if (rule.active === false) return;
      const match = matchRuleForElement(element, { rule, selectorText: rule.selectorText });
      if (!match) return;
      if (!rule.declarations.some((declaration) => declaration.property.startsWith("--"))) return;
      if (!ruleApplies(rule)) return;
      const sourceOrder = rule.sourceOrder ?? index;
      const { specificity } = match;
      for (const declaration of rule.declarations) {
        if (!declaration.property.startsWith("--")) continue;
        const candidate: LocalAliasCandidate = {
          value: declaration.value.trim(),
          important: declaration.important,
          layer: rule.layer,
          layerOrder: rule.layerOrder,
          specificity,
          sourceOrder,
        };
        const previous = candidates.get(declaration.property);
        if (!previous || compareAuthorCascade(candidate, previous) >= 0) {
          candidates.set(declaration.property, candidate);
        }
      }
    });

    // Inline custom properties are inherited too; at inline specificity they are explicit cascade winners.
    for (const property of Array.from(element.style)) {
      if (!property.startsWith("--")) continue;
      const candidate: LocalAliasCandidate = {
        value: element.style.getPropertyValue(property).trim(),
        important: element.style.getPropertyPriority(property) === "important",
        inline: true,
        specificity: 100000000,
        sourceOrder: Number.MAX_SAFE_INTEGER,
      };
      const previous = candidates.get(property);
      if (!previous || compareAuthorCascade(candidate, previous) >= 0) {
        candidates.set(property, candidate);
      }
    }

    for (const [name, candidate] of candidates) aliases.set(name, candidate.value);
  }

  return aliases;
}

interface ElementResolution {
  element: HTMLElement;
  matched: ElementMatch[];
  allMatched: ElementMatch[];
  aliases: ReadonlyMap<string, string>;
}

interface LineageResolution {
  lineage: HTMLElement[];
  byElement: Map<HTMLElement, ElementResolution>;
}

function makeRuleApplies(
  el: HTMLElement,
  evaluator = createContainerQueryEvaluator(el.ownerDocument),
): (rule: MatchedRule) => boolean {
  const matchingContexts = new Map<string, boolean>();
  return (rule: MatchedRule): boolean => {
    const atRules = rule.atRules;
    if (!atRules || atRules.length === 0) return true;
    const key = JSON.stringify(atRules);
    const cached = matchingContexts.get(key);
    if (cached !== undefined) return cached;
    const result = atRulesApplyToElement(el, atRules, evaluator);
    matchingContexts.set(key, result);
    return result;
  };
}

function relevantAncestorRule(rule: MatchedRule): boolean {
  return rule.declarations.some(({ property }) => property.startsWith("--") || INHERITED_PROPERTIES.has(property));
}

function lineageElements(el: HTMLElement): HTMLElement[] {
  const elements: HTMLElement[] = [];
  for (let current: HTMLElement | null = el; current; current = current.parentElement) elements.unshift(current);
  return elements;
}

function queryPairs(el: HTMLElement, matcher: RuleMatcher): ContainerQueryPair[] {
  const pairs: ContainerQueryPair[] = [];
  for (const element of lineageElements(el)) {
    for (const { rule } of matcher.matchesForElement(element).matched) {
      if (element !== el && !relevantAncestorRule(rule)) continue;
      if (rule.declarations.length === 0) continue;
      if (rule.atRules?.some((context) => context.kind === "supports" && !element.ownerDocument.defaultView?.CSS?.supports(context.params))) continue;
      const conditions = (rule.atRules ?? []).filter((context) => context.kind === "container").map((context) => context.params);
      if (conditions.length > 0) pairs.push({ element, conditions });
    }
  }
  return pairs;
}

export function prefetchContainerQueries(
  elements: readonly HTMLElement[],
  state: InteractionState,
  evaluator: ContainerQueryEvaluator,
): void {
  const pairs: ContainerQueryPair[] = [];
  for (const element of elements) {
    const { rules } = collectCssomRules(element.ownerDocument);
    pairs.push(...queryPairs(element, createRuleMatcher(rules, state)));
    if (state === "base") pairs.push(...queryPairs(element, createRuleMatcher(rules, "stable")));
  }
  evaluator.prefetch(pairs);
}

/** Each custom property's winner among the element's own declarations, without what it inherits. */
function ownCustomProperties(element: HTMLElement, matched: readonly ElementMatch[]): Map<string, LocalAliasCandidate> {
  const candidates = new Map<string, LocalAliasCandidate>();
  for (const match of matched) {
    // Conditions are evaluated against the declaration's own element; descendants inherit the alias, not the condition.
    for (const declaration of match.rule.declarations) {
      if (!declaration.property.startsWith("--")) continue;
      const candidate: LocalAliasCandidate = {
        value: declaration.value.trim(), important: declaration.important,
        layer: match.rule.layer, layerOrder: match.rule.layerOrder,
        specificity: match.specificity, sourceOrder: match.rule.sourceOrder ?? 0,
      };
      const previous = candidates.get(declaration.property);
      if (!previous || compareAuthorCascade(candidate, previous) >= 0) candidates.set(declaration.property, candidate);
    }
  }
  for (const property of Array.from(element.style)) {
    if (!property.startsWith("--")) continue;
    const candidate: LocalAliasCandidate = {
      value: element.style.getPropertyValue(property).trim(),
      important: element.style.getPropertyPriority(property) === "important", inline: true,
      specificity: 100000000, sourceOrder: Number.MAX_SAFE_INTEGER,
    };
    const previous = candidates.get(property);
    if (!previous || compareAuthorCascade(candidate, previous) >= 0) candidates.set(property, candidate);
  }
  return candidates;
}

function resolveLineage(
  el: HTMLElement,
  matcher: RuleMatcher,
  evaluator: ContainerQueryEvaluator,
): LineageResolution {
  const lineage = lineageElements(el);
  evaluator.prefetch(queryPairs(el, matcher));
  const byElement = new Map<HTMLElement, ElementResolution>();
  const inheritedAliases = new Map<string, string>();
  for (const element of lineage) {
    const ruleApplies = makeRuleApplies(element, evaluator);
    const { matched: selectorMatches, allMatched } = matcher.matchesForElement(element);
    const matched = selectorMatches.filter(({ rule }) =>
      (element === el || relevantAncestorRule(rule)) && rule.declarations.length > 0 && ruleApplies(rule));
    const candidates = ownCustomProperties(element, matched);
    for (const [name, candidate] of candidates) inheritedAliases.set(name, candidate.value);
    byElement.set(element, { element, matched, allMatched, aliases: new Map(inheritedAliases) });
  }
  return { lineage, byElement };
}

function rowsFromMatches(
  el: HTMLElement,
  matched: ElementMatch[],
  aliases: ReadonlyMap<string, string>,
  tokenTable: TokenTable,
  allMatched: ElementMatch[] = matched,
): ResolvedProperty[] {
  const map = new Map<string, ResolvedProperty>();
  const mediaCandidatesByProperty = new Map<string, Map<string, AtRuleContext>>();

  // Ascending source order with Map.set overwrite gives later-wins for equal specificity; relies on a stable sort.
  const sorted = [...matched].sort((a, b) => (a.rule.sourceOrder ?? 0) - (b.rule.sourceOrder ?? 0));
  const needsDirectionality = sorted.some(({ rule }) =>
    rule.declarations.some(({ property }) => isLogicalBoxProperty(property)));
  const directionality = needsDirectionality ? elementDirectionality(el) : undefined;

  for (const match of allMatched) {
    const mediaAtRules = match.rule.atRules?.filter((atRule) => atRule.kind === "media") ?? [];
    if (mediaAtRules.length === 0) continue;
    for (const declaration of match.rule.declarations) {
      for (const resolved of resolveDeclaration(declaration, tokenTable, aliases, directionality)) {
        let candidates = mediaCandidatesByProperty.get(resolved.property);
        if (!candidates) {
          candidates = new Map();
          mediaCandidatesByProperty.set(resolved.property, candidates);
        }
        for (const atRule of mediaAtRules) {
          candidates.set(`${atRule.kind}\u0000${atRule.params}`, atRule);
        }
      }
    }
  }

  for (const m of sorted) {
    const { rule, branch, specificity } = m;
    for (const decl of rule.declarations) {
      for (const resolved of resolveDeclaration(decl, tokenTable, aliases, directionality)) {
        const candidate: ResolvedProperty = {
          property: resolved.property,
          tokenName: resolved.tokenName,
          declaredValue: resolved.declaredValue,
          sourceProperty: resolved.sourceProperty,
          resolvedValue: resolved.resolvedValue,
          authored: resolved.declaredValue,
          computed: "",
          tokens: resolved.tokens,
          opacity: resolved.opacity,
          propertyOpacity: resolved.propertyOpacity,
          color: resolved.color,
          modifiers: resolved.modifiers,
          capability: resolved.capability,
          resolvedTokenValue: resolved.resolvedTokenValue,
          diagnostic: resolved.diagnostic,
          structure: resolved.structure,
          atRules: rule.atRules,
          confidence: resolved.tokenName ? "probable" : "unknown",
          evidence: {
            selector: branch,
            sourceOrder: rule.sourceOrder,
            specificity,
            important: Boolean(resolved.important),
            layer: rule.layer,
            layerOrder: rule.layerOrder,
            reason: resolved.tokenName ? "authored declaration references a catalog token" : "no catalog token reference",
          },
        };
        const previous = map.get(resolved.property);
        if (!previous || compareCandidate(candidate, previous) >= 0) map.set(resolved.property, candidate);
      }
    }
  }
  const rows = Array.from(map.values()).slice(0, MAX_PROPERTIES);
  for (const row of rows) {
    const localValues = localValuesOf(row.declaredValue, tokenTable, aliases);
    if (localValues) row.localValues = localValues;
    const candidates = mediaCandidatesByProperty.get(row.property);
    if (!candidates || candidates.size === 0) continue;
    const winningMedia = (row.atRules ?? []).filter((atRule) => atRule.kind === "media");
    const winningKeys = new Set(winningMedia.map((atRule) => `${atRule.kind}\u0000${atRule.params}`));
    const allCandidates: AtRuleCandidate[] = [];
    let insertedWinningStack = false;
    for (const atRule of candidates.values()) {
      const key = `${atRule.kind}\u0000${atRule.params}`;
      if (winningKeys.has(key)) {
        if (!insertedWinningStack) {
          allCandidates.push(...winningMedia.map((winningAtRule) => ({ ...winningAtRule, active: true })));
          insertedWinningStack = true;
        }
      } else {
        allCandidates.push({ ...atRule, active: false });
      }
    }
    if (!insertedWinningStack) {
      allCandidates.push(...winningMedia.map((winningAtRule) => ({ ...winningAtRule, active: true })));
    }
    row.atRuleCandidates = allCandidates;
  }
  inferDialectClassTokens(el, tokenTable, rows);
  readDialectDeclarations(el, matched, tokenTable, rows);
  for (const row of rows) {
    if (row.capability !== "raw" || row.diagnostic) continue;
    const value = row.authored ?? row.declaredValue ?? "";
    if (!canBecomeNumeric(value)) continue;
    const numeric = row.resolvedValue ?? row.computed ?? "";
    if (!numeric) continue;
    row.capability = capabilityFor(row.property, numeric, tokenTable);
  }
  return rows;
}

export function resolveRuleFixture(
  el: HTMLElement,
  rules: MatchedRule[],
  tokenTable: TokenTable,
): ResolvedProperty[] {
  const ruleApplies = makeRuleApplies(el);
  const matched: ElementMatch[] = [];
  const allMatched: ElementMatch[] = [];
  for (const rule of rules) {
    const match = matchRuleForElement(el, { rule, selectorText: rule.selectorText });
    if (!match) continue;
    allMatched.push(match);
    if (rule.active === false) continue;
    if (!ruleApplies(rule)) continue;
    matched.push(match);
  }
  const localAliases = collectLocalAliases(el, rules);
  return rowsFromMatches(el, matched, localAliases, tokenTable, allMatched);
}

function compareCandidate(a: ResolvedProperty, b: ResolvedProperty): number {
  return compareAuthorCascade(
    {
      important: a.evidence.important,
      inline: a.evidence.selector === "[style]",
      layer: a.evidence.layer,
      layerOrder: a.evidence.layerOrder,
      specificity: a.evidence.specificity ?? 0,
      sourceOrder: a.evidence.sourceOrder ?? 0,
    },
    {
      important: b.evidence.important,
      inline: b.evidence.selector === "[style]",
      layer: b.evidence.layer,
      layerOrder: b.evidence.layerOrder,
      specificity: b.evidence.specificity ?? 0,
      sourceOrder: b.evidence.sourceOrder ?? 0,
    },
  );
}

function inferDialectClassTokens(
  el: HTMLElement,
  tokenTable: TokenTable,
  rows: ResolvedProperty[],
): void {
  for (const className of Array.from(el.classList)) {
    for (const dialect of STYLING_DIALECTS) {
      const reading = dialect.readClass?.(className);
      if (!reading) continue;
      const row = rows.find((candidate) => reading.properties.includes(candidate.property));
      if (!row || row.tokenName) continue;
      const entry = tokenTable[reading.tokenCssName];
      if (!entry || entry.adapter !== dialect.name) continue;
      row.tokenName = reading.tokenCssName;
      row.declaredValue = reading.expression;
      row.authored = reading.expression;
      row.tokens = [{ name: reading.tokenCssName, origin: inspectorTokenOrigin(entry) }];
      const colorInterpretation = resolveTokenValue(reading.expression, tokenTable, EMPTY_LOCAL_ALIASES);
      row.opacity = colorInterpretation.opacity;
      row.color = colorInterpretation.color;
      row.modifiers = reading.alpha === undefined ? [] : [{ kind: "alpha", value: reading.alpha }];
      row.capability = "color";
      row.resolvedTokenValue = entry.value;
      row.evidence.reason = `${dialect.label} utility mapped to its base catalog token`;
      row.confidence = "probable";
    }
  }
}

function readDialectDeclarations(
  el: HTMLElement,
  matched: readonly ElementMatch[],
  tokenTable: TokenTable,
  rows: ResolvedProperty[],
): void {
  let own: ReadonlyMap<string, LocalAliasCandidate> | undefined;
  const ownProperty = (name: string): string | undefined => (own ??= ownCustomProperties(el, matched)).get(name)?.value;
  rows.forEach((row, index) => {
    for (const dialect of STYLING_DIALECTS) {
      const value = dialect.readDeclaration?.(row.property, row.declaredValue, {
        classNames: Array.from(el.classList),
        ownProperty,
        tokenValue: (cssName) => tokenTable[cssName]?.value,
      });
      if (!value) continue;
      const { important: _important, ...reading } = resolveDeclaration({ property: row.property, value }, tokenTable)[0]!;
      rows[index] = {
        ...row,
        ...reading,
        authored: value,
        confidence: "probable",
        evidence: { ...row.evidence, reason: `${dialect.label} utility mapped to its catalog token` },
      };
      return;
    }
  });
}

interface ResolvedPropertiesSnapshot {
  elementRevision: number;
  stylesheetRevision: number;
  tokenTable: TokenTable;
  dynamicMatchKey: string;
  rows: ResolvedProperty[];
}

const stateResolutionSnapshots = new WeakMap<HTMLElement, Map<InteractionState, ResolvedPropertiesSnapshot>>();

const INHERITED_PROPERTIES = new Set([
  "color", "font", "font-family", "font-size", "font-style", "font-variant", "font-weight",
  "letter-spacing", "line-height", "text-align", "text-indent", "text-transform", "visibility",
  "white-space", "word-spacing", "cursor",
]);

function resolveInheritedProperties(
  el: HTMLElement,
  tokenTable: TokenTable,
  lineage: LineageResolution,
  result: ResolvedProperty[],
  inaccessible: boolean,
): ResolvedProperty[] {
  const computed = getElementComputedStyle(el);
  const seenProperties = new Set(result.map((p) => p.property));
  const traced: PaintedCheck[] = [];
  const tracedRows: ResolvedProperty[] = [];
  let ancestor: HTMLElement | null = el.parentElement;
  while (ancestor) {
    const entry = lineage.byElement.get(ancestor);
    if (entry) {
      const ancestorComputed = getElementComputedStyle(ancestor);
      for (const candidate of rowsFromMatches(ancestor, entry.matched, entry.aliases, tokenTable, entry.allMatched)) {
        if (seenProperties.has(candidate.property)) continue;
        if (!INHERITED_PROPERTIES.has(candidate.property) && !candidate.property.startsWith("--")) continue;
        const ancestorVal = ancestorComputed.getPropertyValue(candidate.property).trim();
        const elVal = computed.getPropertyValue(candidate.property).trim();
        if (ancestorVal && ancestorVal === elVal) {
          hydratePropertyOpacity(candidate, ancestorVal);
          const row: ResolvedProperty = {
            ...candidate,
            resolvedValue: elVal,
            confidence: candidate.tokenName ? "probable" : "unknown",
            evidence: { ...candidate.evidence, inheritedFrom: ancestor.tagName.toLowerCase(), inaccessibleStylesheet: inaccessible || undefined, reason: "inherited property traced through the ancestor cascade" },
          };
          result.push(row);
          if (candidate.tokenName && !inaccessible && !candidate.evidence.layer) {
            traced.push({ el: ancestor, row: candidate, painted: ancestorVal });
            tracedRows.push(row);
          }
          seenProperties.add(candidate.property);
        }
      }
    }
    ancestor = ancestor.parentElement;
  }
  candidatesMatchPainted(traced).forEach((validated, index) => {
    if (validated) tracedRows[index]!.confidence = "exact";
  });

  return result;
}

function resolveMatchedProperties(
  el: HTMLElement,
  tokenTable: TokenTable,
  lineage: LineageResolution,
  inaccessible: boolean,
  mode: "live" | "stable" | InteractionState,
): ResolvedProperty[] {
  const entry = lineage.byElement.get(el)!;
  const result = rowsFromMatches(el, entry.matched, entry.aliases, tokenTable, entry.allMatched);
  const computed = getElementComputedStyle(el);
  if (mode !== "stable") annotatePaintedValues(el, result, computed, inaccessible, mode);

  applyInlineDeclarations(el, result, tokenTable, entry.aliases, computed, inaccessible);
  hydratePropertyOpacityRows(result, computed);
  promoteNumericCalcRows(result, tokenTable);
  return resolveInheritedProperties(el, tokenTable, lineage, result, inaccessible);
}

function annotatePaintedValues(
  el: HTMLElement,
  result: ResolvedProperty[],
  computed: CSSStyleDeclaration,
  inaccessible: boolean,
  mode: "live" | InteractionState,
): void {
  const painted: ResolvedProperty[] = [];
  for (const prop of result) {
    const cv = computed.getPropertyValue(prop.property);
    if (cv && !/\b(?:var|calc)\s*\(/.test(cv)) {
      // Hypothetical states keep the authored value; live/base take the painted value.
      if (mode === "live" || mode === "base" || !prop.resolvedValue) prop.resolvedValue = cv;
      prop.computed = cv;
      if (mode === "live") hydratePropertyOpacity(prop, cv);
      painted.push(prop);
    }
  }
  candidatesMatchPainted(painted.map((prop) => ({ el, row: prop, painted: prop.computed ?? "" }))).forEach((validated, index) => {
    const prop = painted[index]!;
    prop.confidence = validated && !inaccessible && !prop.evidence.layer ? "exact" : prop.tokenName ? "probable" : "unknown";
    prop.evidence.inaccessibleStylesheet = inaccessible || undefined;
    prop.evidence.reason = prop.tokenName
      ? (validated ? "authored token declaration validated against computed style" : "authored token candidate could not be proven uniquely")
      : "painted value has no attributable catalog token";
  });
}

export function getResolvedProperties(
  el: HTMLElement,
  tokenTable: TokenTable,
  evaluator = createContainerQueryEvaluator(el.ownerDocument),
): ResolvedProperty[] {
  const doc = el.ownerDocument ?? document;
  const { rules, inaccessible } = collectCssomRules(doc);
  const lineage = resolveLineage(el, createRuleMatcher(rules, "live"), evaluator);
  return resolveMatchedProperties(el, tokenTable, lineage, inaccessible, "live");
}

function applyInlineDeclarations(
  el: HTMLElement,
  result: ResolvedProperty[],
  tokenTable: TokenTable,
  aliases: ReadonlyMap<string, string>,
  computed: CSSStyleDeclaration,
  inaccessible: boolean,
): void {
  const inlineProperties = Array.from(el.style);
  const directionality = inlineProperties.some(isLogicalBoxProperty)
    ? directionalityFromComputed(el, computed)
    : undefined;
  const validations: Array<{ check: PaintedCheck; row: ResolvedProperty }> = [];
  for (const property of inlineProperties) {
    const value = el.style.getPropertyValue(property);
    const declarations = resolveDeclaration({
      property,
      value,
      important: el.style.getPropertyPriority(property) === "important",
    }, tokenTable, aliases, directionality);
    for (const declaration of declarations) {
      const painted = computed.getPropertyValue(declaration.property);
      const row: ResolvedProperty = {
        property: declaration.property,
        tokenName: declaration.tokenName,
        declaredValue: declaration.declaredValue,
        sourceProperty: declaration.sourceProperty,
        resolvedValue: painted,
        authored: declaration.declaredValue,
        computed: painted,
        tokens: declaration.tokens,
        opacity: declaration.opacity,
        propertyOpacity: declaration.propertyOpacity,
        color: declaration.color,
        modifiers: declaration.modifiers,
        capability: declaration.capability,
        resolvedTokenValue: declaration.resolvedValue,
        diagnostic: declaration.diagnostic,
        structure: declaration.structure,
        localValues: localValuesOf(declaration.declaredValue, tokenTable, aliases),
        confidence: "unknown",
        evidence: { selector: "[style]", specificity: 100000000, important: Boolean(declaration.important), inaccessibleStylesheet: inaccessible || undefined, reason: declaration.tokenName ? "inline token declaration validated against computed style" : "inline declaration contains no catalog token" },
      };
      if (declaration.tokenName) validations.push({ check: { el, row, painted }, row });
      const index = result.findIndex((item) => item.property === declaration.property);
      if (index < 0) result.push(row);
      else if (compareCandidate(row, result[index]!) >= 0) result[index] = row;
    }
  }
  candidatesMatchPainted(validations.map(({ check }) => check)).forEach((validated, index) => {
    if (!validated) return;
    const { row } = validations[index]!;
    row.confidence = inaccessible ? "probable" : "exact";
    row.evidence.reason = "inline token declaration validated against computed style";
  });
}

function promoteNumericCalcRows(result: ResolvedProperty[], tokenTable: TokenTable): void {
  // A static-token calc() is already resolved to a pixel value; reclassify so the UI allows numeric editing.
  for (const prop of result) {
    if (prop.capability !== "raw" || prop.diagnostic) continue;
    const value = prop.authored ?? prop.declaredValue ?? "";
    if (!canBecomeNumeric(value)) continue;
    const numeric = prop.computed ?? prop.resolvedValue ?? "";
    if (!numeric) continue;
    prop.capability = capabilityFor(prop.property, numeric, tokenTable);
  }
}

export function getResolvedPropertiesForState(
  el: HTMLElement,
  tokenTable: TokenTable,
  state: InteractionState,
  evaluator = createContainerQueryEvaluator(el.ownerDocument),
): ResolvedProperty[] {
  const doc = el.ownerDocument ?? document;
  const revisions = getDocumentRevisions(doc);
  const { rules, inaccessible } = collectCssomRules(doc);
  const matcher = createRuleMatcher(rules, state);
  const dynamicMatchKey = matcher.dynamicMatchKey(el);
  let snapshots = stateResolutionSnapshots.get(el);
  if (!snapshots) {
    snapshots = new Map();
    stateResolutionSnapshots.set(el, snapshots);
  }
  const cached = snapshots.get(state);
  if (cached
    && queryPairs(el, matcher).length === 0
    && cached.elementRevision === revisions.element
    && cached.stylesheetRevision === revisions.stylesheet
    && cached.tokenTable === tokenTable
    && cached.dynamicMatchKey === dynamicMatchKey) {
    return cached.rows;
  }

  const lineage = resolveLineage(el, matcher, evaluator);
  const rows = resolveMatchedProperties(el, tokenTable, lineage, inaccessible, state);
  registerResolutionLineage(el);
  snapshots.set(state, {
    elementRevision: revisions.element,
    stylesheetRevision: revisions.stylesheet,
    tokenTable,
    dynamicMatchKey,
    rows,
  });
  return rows;
}

// Attribution is irrelevant to which rule wins, and one stable table keeps the per-state snapshots reusable.
const NO_TOKENS: TokenTable = {};

/** A shorthand row covers its longhands (`background` sets `background-color`), and a shorthand edit covers its rows. */
function declaresProperty(row: ResolvedProperty, property: string): boolean {
  return row.property === property
    || row.sourceProperty === property
    || row.property.startsWith(`${property}-`)
    || property.startsWith(`${row.property}-`);
}

/** States whose own rule wins the property; a base edit leaves them alone. */
export function statesOverridingProperty(el: HTMLElement, property: string): Array<Exclude<InteractionState, "base">> {
  const doc = el.ownerDocument ?? document;
  const { rules } = collectCssomRules(doc);
  const overriding: Array<Exclude<InteractionState, "base">> = [];
  for (const state of getAvailableInteractionStates(el)) {
    if (state === "base") continue;
    for (const row of getResolvedPropertiesForState(el, NO_TOKENS, state)) {
      const { selector, sourceOrder, inheritedFrom } = row.evidence;
      if (!declaresProperty(row, property) || inheritedFrom || selector === undefined || sourceOrder === undefined) continue;
      const rule = rules[sourceOrder];
      if (rule && isStateBranch(rule.selectorText, selector, state)) {
        overriding.push(state);
        break;
      }
    }
  }
  return overriding;
}

const stableTokenCache = new WeakMap<HTMLElement, ResolvedPropertiesSnapshot>();

/** Cascade without transient interaction selectors, so an editor stays linked beneath a live :hover/:focus paint. */
export function getResolvedPropertiesStable(
  el: HTMLElement,
  tokenTable: TokenTable,
  evaluator = createContainerQueryEvaluator(el.ownerDocument),
): ResolvedProperty[] {
  const doc = el.ownerDocument ?? document;
  const revisions = getDocumentRevisions(doc);
  const { rules, inaccessible } = collectCssomRules(doc);
  const matcher = createRuleMatcher(rules, "stable");
  const dynamicMatchKey = matcher.dynamicMatchKey(el);
  const cached = stableTokenCache.get(el);
  if (cached
    && queryPairs(el, matcher).length === 0
    && cached.elementRevision === revisions.element
    && cached.stylesheetRevision === revisions.stylesheet
    && cached.tokenTable === tokenTable
    && cached.dynamicMatchKey === dynamicMatchKey) {
    return cached.rows;
  }
  const lineage = resolveLineage(el, matcher, evaluator);
  const rows = resolveMatchedProperties(el, tokenTable, lineage, inaccessible, "stable");
  stableTokenCache.set(el, {
    elementRevision: revisions.element,
    stylesheetRevision: revisions.stylesheet,
    tokenTable,
    dynamicMatchKey,
    rows,
  });
  return rows;
}
