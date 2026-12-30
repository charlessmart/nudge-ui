import type { MatchedRule } from "../../css/model/index.ts";
import { INTERACTION_STATES, type InteractionState } from "../shell/styleState.ts";
import { collectRules, declarationsFromCssom } from "../tokens/resolution/cssomCollector.ts";
import { branchForState } from "../tokens/resolution/ruleMatching.ts";
import { computeSpecificity, selectorPseudoClasses, selectorSubjectKey, splitSelectorAtTopLevel } from "../tokens/resolution/selectorSemantics.ts";
import type { StyleRule } from "./managedStylesheet.ts";

const MANAGED_SOURCE = "#nudge-ui-styles";
const ID_BOOST = ":not(#nudge-ui-boost)";
const CLASS_BOOST = ":not([data-nudge-ui-boost])";
const interactionStates = new Set<string>(INTERACTION_STATES);

type Specificity = [ids: number, classes: number, types: number];

function specificityOf(selector: string): Specificity {
  const value = computeSpecificity(selector.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""'));
  return [Math.floor(value / 1000000), Math.floor(value / 10000) % 100, Math.floor(value / 100) % 100];
}

function compare(a: Specificity, b: Specificity): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

const longhandMemo = new Map<string, readonly string[] | null>();

function longhands(doc: Document, property: string): readonly string[] | null {
  const cached = longhandMemo.get(property);
  if (cached !== undefined) return cached;
  const style = doc.createElement("div").style;
  style.setProperty(property, "initial");
  const expanded = Array.from({ length: style.length }, (_, index) => style.item(index));
  const result = expanded.length > 0 ? expanded : null;
  longhandMemo.set(property, result);
  return result;
}

function overlaps(doc: Document, a: string, b: string): boolean {
  if (a === b) return true;
  if (a.startsWith("--") || b.startsWith("--")) return false;
  const aLonghands = longhands(doc, a);
  const bLonghands = longhands(doc, b);
  if (!aLonghands || !bLonghands) return a.startsWith(`${b}-`) || b.startsWith(`${a}-`);
  return aLonghands.some((longhand) => bLonghands.includes(longhand));
}

function stateOf(branch: string): InteractionState {
  const pseudo = selectorPseudoClasses(branch).find(({ name }) => interactionStates.has(name));
  return (pseudo?.name ?? "base") as InteractionState;
}

function boostFor(own: Specificity, competitor: Specificity): string {
  if (compare(own, competitor) >= 0) return "";
  const ids = competitor[0] - own[0];
  const classDeficit = competitor[1] - own[1];
  const classes = Math.max(0, classDeficit) + (classDeficit >= 0 && competitor[2] > own[2] ? 1 : 0);
  return ID_BOOST.repeat(ids) + CLASS_BOOST.repeat(classes);
}

interface BranchBoost {
  readonly selector: string;
  readonly important: ReadonlySet<string>;
}

function branchTargets(doc: Document, branch: string): HTMLElement[] {
  if (branch.includes("::")) return [];
  const targetSelector = branchForState(branch, stateOf(branch));
  if (!targetSelector) return [];
  try {
    return Array.from(doc.querySelectorAll<HTMLElement>(targetSelector));
  } catch {
    return [];
  }
}

interface Targets {
  readonly elements: readonly HTMLElement[];
  /** Subject keys the elements can satisfy, so most page selectors are dismissed without a match. */
  readonly keys: ReadonlySet<string>;
}

interface PageDeclaration {
  readonly rule: MatchedRule;
  readonly important: boolean;
}

interface RaisedBranch {
  readonly state: InteractionState;
  readonly properties: readonly string[];
  readonly important: ReadonlySet<string>;
  readonly specificity: Specificity;
  readonly elements: ReadonlySet<HTMLElement>;
}

/** What the managed rules are raised against. It lives for one pass, so nothing has to say when it goes stale. */
interface PageCascade {
  readonly declarations: ReadonlyMap<string, readonly PageDeclaration[]>;
  readonly unreadable: boolean;
  readonly targets: Map<string, Targets>;
  /** The managed rules before this one, which it has to win from where they are about the same element. */
  readonly raised: RaisedBranch[];
}

function readPageCascade(doc: Document): PageCascade {
  const declarations = new Map<string, PageDeclaration[]>();
  for (const rule of collectRules(doc).rules) {
    // Layered `!important` outranks unlayered `!important`, so a layered rule cannot be beaten from here.
    if (rule.source === MANAGED_SOURCE || rule.layer || rule.active === false) continue;
    for (const { property, important = false } of rule.declarations) {
      const declared = declarations.get(property);
      if (declared) declared.push({ rule, important });
      else declarations.set(property, [{ rule, important }]);
    }
  }
  return { declarations, unreadable: hasUnreadableStylesheet(doc), targets: new Map(), raised: [] };
}

function targetsOf(doc: Document, branch: string, page: PageCascade): Targets {
  const known = page.targets.get(branch);
  if (known) return known;
  const elements = branchTargets(doc, branch);
  const keys = new Set<string>();
  for (const element of elements) {
    for (const className of element.classList) keys.add(`.${className}`);
    if (element.id) keys.add(`#${element.id}`);
    keys.add(`<${element.localName.toLowerCase()}`);
  }
  const targets = { elements, keys };
  page.targets.set(branch, targets);
  return targets;
}

function matchesAny({ elements, keys }: Targets, selector: string): boolean {
  const key = selectorSubjectKey(selector);
  if (key !== null && !keys.has(key)) return false;
  try {
    return elements.some((element) => element.matches(selector));
  } catch {
    return false;
  }
}

/** A stylesheet from another origin hides its rules, so nothing can be tied; the preview has to outrank whatever is in it. */
function hasUnreadableStylesheet(doc: Document): boolean {
  return Array.from(doc.styleSheets).some((sheet) => {
    try { return sheet.cssRules === null; } catch { return true; }
  });
}

/** Raise a selector branch to tie the strongest author rule; page `!important` outranks specificity and is reported instead. */
function boostBranch(doc: Document, branch: string, properties: readonly string[], page: PageCascade): BranchBoost {
  const important = new Set<string>();
  const targets = targetsOf(doc, branch, page);
  if (targets.elements.length === 0) return { selector: branch, important };
  const state = stateOf(branch);
  const competitors = new Map<MatchedRule, Set<string>>();
  for (const [declared, declarations] of page.declarations) {
    const contested = properties.filter((property) => overlaps(doc, property, declared));
    if (contested.length === 0) continue;
    for (const declaration of declarations) {
      let raised = competitors.get(declaration.rule);
      if (!raised) competitors.set(declaration.rule, raised = new Set());
      if (declaration.important) for (const property of contested) raised.add(property);
    }
  }
  let strongest: Specificity = [0, 0, 0];
  for (const [rule, raised] of competitors) {
    for (const part of splitSelectorAtTopLevel(rule.selectorText, ",")) {
      const competitor = part.trim();
      const testable = branchForState(competitor, state);
      if (!testable) continue;
      const specificity = specificityOf(competitor);
      const stronger = compare(specificity, strongest) > 0;
      if (!stronger && [...raised].every((property) => important.has(property))) continue;
      if (!matchesAny(targets, testable)) continue;
      if (stronger) strongest = specificity;
      for (const property of raised) important.add(property);
    }
  }
  if (page.unreadable) strongest = [Math.max(strongest[0], 2), strongest[1], strongest[2]];
  for (const earlier of page.raised) {
    if (earlier.state !== state) continue;
    const contested = properties.filter((property) => earlier.properties.some((other) => overlaps(doc, property, other)));
    if (contested.length === 0 || !targets.elements.some((element) => earlier.elements.has(element))) continue;
    if (compare(earlier.specificity, strongest) > 0) strongest = earlier.specificity;
    for (const property of contested) if ([...earlier.important].some((other) => overlaps(doc, property, other))) important.add(property);
  }
  const selector = branch + boostFor(specificityOf(branch), strongest);
  page.raised.push({ state, properties, important, specificity: specificityOf(selector), elements: new Set(targets.elements) });
  return { selector, important };
}

function boostSelector(doc: Document, selector: string, properties: readonly string[], page: PageCascade): { selector: string | null; important: ReadonlySet<string> } {
  const branches = splitSelectorAtTopLevel(selector, ",").map((branch) => branch.trim());
  const boosted = branches.map((branch) => boostBranch(doc, branch, properties, page));
  const important = new Set(boosted.flatMap((branch) => [...branch.important]));
  const unchanged = boosted.every((branch, index) => branch.selector === branches[index]);
  return { selector: unchanged ? null : boosted.map((branch) => branch.selector).join(", "), important };
}

export function managedStylesheetTargets(doc: Document, sheet: CSSStyleSheet): Set<Element> {
  const view = doc.defaultView;
  const targets = new Set<Element>();
  if (!view) return targets;
  const visit = (list: CSSRuleList): void => {
    for (const rule of Array.from(list)) {
      if (rule instanceof view.CSSStyleRule) {
        for (const branch of splitSelectorAtTopLevel(rule.selectorText, ",")) {
          for (const target of branchTargets(doc, branch.trim())) targets.add(target);
        }
      } else if ("cssRules" in rule) {
        visit((rule as CSSGroupingRule).cssRules);
      }
    }
  };
  visit(sheet.cssRules);
  return targets;
}

export function boostManagedStylesheet(doc: Document, sheet: CSSStyleSheet): boolean {
  const view = doc.defaultView;
  if (!view) return false;
  const page = readPageCascade(doc);
  let changed = false;
  const visit = (list: CSSRuleList): void => {
    for (const rule of Array.from(list)) {
      if (rule instanceof view.CSSStyleRule) {
        const { selector, important } = boostSelector(doc, rule.selectorText, declarationsFromCssom(rule.style).map(({ property }) => property), page);
        if (selector && selector !== rule.selectorText) {
          rule.selectorText = selector;
          changed = true;
        }
        for (const property of important) {
          if (rule.style.getPropertyPriority(property) === "important") continue;
          rule.style.setProperty(property, rule.style.getPropertyValue(property), "important");
          changed = true;
        }
      } else if ("cssRules" in rule) {
        visit((rule as CSSGroupingRule).cssRules);
      }
    }
  };
  visit(sheet.cssRules);
  return changed;
}
