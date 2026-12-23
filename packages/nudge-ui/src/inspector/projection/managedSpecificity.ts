import type { MatchedRule } from "../../css/model/index.ts";
import { INTERACTION_STATES, type InteractionState } from "../shell/styleState.ts";
import { collectRules, declarationsFromCssom } from "../tokens/resolution/cssomCollector.ts";
import { branchForState, createRuleMatcher } from "../tokens/resolution/ruleMatching.ts";
import { computeSpecificity, selectorPseudoClasses, splitSelectorAtTopLevel } from "../tokens/resolution/selectorSemantics.ts";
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

function competingSpecificity(rule: MatchedRule, target: Element, state: InteractionState): Specificity {
  let strongest: Specificity = [0, 0, 0];
  for (const branch of splitSelectorAtTopLevel(rule.selectorText, ",")) {
    const testable = branchForState(branch.trim(), state);
    if (!testable) continue;
    try {
      if (!target.matches(testable)) continue;
    } catch {
      continue;
    }
    const specificity = specificityOf(branch.trim());
    if (compare(specificity, strongest) > 0) strongest = specificity;
  }
  return strongest;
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

/** A stylesheet from another origin hides its rules, so nothing can be tied; the preview has to outrank whatever is in it. */
function hasUnreadableStylesheet(doc: Document): boolean {
  return Array.from(doc.styleSheets).some((sheet) => {
    try { return sheet.cssRules === null; } catch { return true; }
  });
}

/** Raise a selector branch to tie the strongest author rule; page `!important` outranks specificity and is reported instead. */
function boostBranch(doc: Document, branch: string, properties: readonly string[], rules: MatchedRule[]): BranchBoost {
  const targets = branchTargets(doc, branch);
  if (targets.length === 0) return { selector: branch, important: new Set() };
  const state = stateOf(branch);
  const matcher = createRuleMatcher(rules, state);
  let strongest: Specificity = [0, 0, 0];
  const important = new Set<string>();
  for (const target of targets) {
    for (const match of matcher.matchesForElement(target).matched) {
      const { rule } = match;
      // Layered `!important` outranks unlayered `!important`, so a layered rule cannot be beaten from here.
      if (rule.source === MANAGED_SOURCE || rule.layer) continue;
      let competes = false;
      for (const declaration of rule.declarations) {
        for (const property of properties) {
          if (!overlaps(doc, property, declaration.property)) continue;
          competes = true;
          if (declaration.important) important.add(property);
        }
      }
      if (!competes) continue;
      const specificity = competingSpecificity(rule, target, state);
      if (compare(specificity, strongest) > 0) strongest = specificity;
    }
  }
  if (hasUnreadableStylesheet(doc)) strongest = [Math.max(strongest[0], 2), strongest[1], strongest[2]];
  return { selector: branch + boostFor(specificityOf(branch), strongest), important };
}

function boostSelector(doc: Document, selector: string, properties: readonly string[], rules: MatchedRule[]): { selector: string | null; important: ReadonlySet<string> } {
  const branches = splitSelectorAtTopLevel(selector, ",").map((branch) => branch.trim());
  const boosted = branches.map((branch) => boostBranch(doc, branch, properties, rules));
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
  const collected = collectRules(doc).rules;
  let changed = false;
  const visit = (list: CSSRuleList): void => {
    for (const rule of Array.from(list)) {
      if (rule instanceof view.CSSStyleRule) {
        const { selector, important } = boostSelector(doc, rule.selectorText, declarationsFromCssom(rule.style).map(({ property }) => property), collected);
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
