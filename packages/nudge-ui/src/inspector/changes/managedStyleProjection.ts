import type { PreviewResult, StyleRule } from "../projection/managedStylesheet.ts";
import { verifyPreview } from "../projection/managedStylesheet.ts";
import { getElementComputedStyle } from "../runtime/domRealm.ts";
import { getSelectedElement } from "../selection/selectionStore.ts";
import { instanceSelector } from "../projection/renderedInstance.ts";
import { selectorExcludingStates, selectorForInteractionState } from "../shell/styleState.ts";
import { selectorForInteractionStatePreview } from "../shell/interactionStatePreview.ts";
import {
  isComponentChange,
  isTextContentChange,
  isTokenChange,
  type ChangeRecord,
  type PreviewableChangeRecord,
} from "./types.ts";
import { tokenReference } from "./model.ts";
import { scopeSelectorToVariant } from "../componentSemantics/variantMarkers.ts";

function requestedStyleValue(change: PreviewableChangeRecord): string {
  if (isTokenChange(change)) return change.rawValue;
  if (change.newToken) return tokenReference(change.newToken);
  return change.rawValue ?? "";
}

function projectedStyleValue(change: PreviewableChangeRecord): string {
  const value = requestedStyleValue(change);
  // A style attribute outranks selectors, so an inline edit needs `!important` to win.
  const important = isTokenChange(change) ? change.important : change.inlineSource !== undefined;
  return important && value && !/!\s*important\s*$/i.test(value)
    ? `${value} !important`
    : value;
}

function ruleKey(change: PreviewableChangeRecord): string {
  const context = isTokenChange(change) ? JSON.stringify(change.context) : "";
  return `${selectorForManagedChange(change) ?? change.selector}\u0000${change.property}\u0000${context}`;
}

export function selectorForManagedChange(change: PreviewableChangeRecord): string | null {
  if (isTokenChange(change)) return change.selector;
  const preserved = change.preservedStates ?? [];
  if (change.scope === "rendered-instance") {
    if (!change.instanceOverride) return null;
    const selector = instanceSelector(change.instanceOverride);
    return selector ? selectorExcludingStates(selectorForInteractionState(selector, change.state ?? "base"), preserved) : null;
  }
  const selector = change.variantScope ? scopeSelectorToVariant(change.selector, change.variantScope) : change.selector;
  return selectorExcludingStates(selector, preserved);
}

export function buildManagedStyleRules(changes: ChangeRecord[]): StyleRule[] {
  const sourceRules = new Map<string, StyleRule>();
  const instanceRules = new Map<string, StyleRule>();
  for (const change of changes) {
    if (isComponentChange(change) || isTextContentChange(change)) continue;
    const value = projectedStyleValue(change);
    if (!value) continue;
    const selector = selectorForManagedChange(change);
    if (!selector) continue;
    const key = ruleKey(change);
    const map = !isTokenChange(change) && change.scope === "rendered-instance"
      ? instanceRules
      : sourceRules;
    const existing = map.get(key);
    if (existing) {
      existing.declarations[change.property] = value;
    } else {
      map.set(key, {
        selector,
        declarations: { [change.property]: value },
        context: isTokenChange(change) ? change.context : undefined,
      });
    }
  }
  // Source-site rules are the default; rendered-instance rules come last so their extra marker specificity wins.
  return [...sourceRules.values(), ...instanceRules.values()];
}

export function verifyManagedStyleProjection(
  change: PreviewableChangeRecord,
  selectedElement?: HTMLElement | null,
  ownerDocument: Document = document,
): PreviewResult | null {
  // Deferred verification must use the selection from commit time; the live selection can belong to the wrong document and manufacture a conflict.
  const selected = selectedElement === undefined
    ? getSelectedElement()?.domElement ?? null
    : selectedElement;
  const requestedValue = requestedStyleValue(change);
  // A Canvas-only iframe selection cannot be verified synchronously; leave the result unknown rather than claiming it is stale.
  if (selected && selected.ownerDocument !== ownerDocument) {
    return null;
  }
  let targets: HTMLElement[] = [];
  try {
    const selector = selectorForManagedChange(change);
    targets = selector ? Array.from(ownerDocument.querySelectorAll<HTMLElement>(selectorForInteractionStatePreview(selector))) : [];
  } catch {
    targets = [];
  }
  return verifyTargets(change, targets, requestedValue);
}

const PLACE_DEPENDENT = /%|\d(?:em|ex|ch|cap|ic|lh|cq\w+)\b|\b(?:attr|env|light-dark)\(|\b(?:inherit|unset|revert|revert-layer|currentcolor|bolder|lighter|larger|smaller)\b/i;

function dependsOnPlace(property: string, value: string): boolean {
  return value.trim() === "" || PLACE_DEPENDENT.test(value) || (property === "line-height" && /^\s*[\d.]+\s*$/.test(value));
}

/**
 * What the requested value computes from at each element: text when that is all of it, or the element that has to be
 * asked, for values such as `2em` that depend on where the element sits.
 */
function placeReader(property: string, value: string): (target: HTMLElement) => string | Element {
  if (property.startsWith("--")) return (target) => target;
  const parentOf = (target: HTMLElement): Element => target.parentElement ?? target;
  const tokens = Array.from(value.matchAll(/var\(\s*(--[^\s,)]+)/g), (match) => match[1]!);
  if (dependsOnPlace(property, value)) return parentOf;
  if (tokens.length === 0) return () => "";
  const byParent = new Map<Element, string | Element>();
  return (target) => {
    const parent = parentOf(target);
    let place = byParent.get(parent);
    if (place === undefined) {
      const style = getElementComputedStyle(parent);
      const values = tokens.map((token) => style.getPropertyValue(token));
      place = values.some((resolved) => dependsOnPlace(property, resolved)) ? parent : values.join("\u0000");
      byParent.set(parent, place);
    }
    return place;
  };
}

function verifyTargets(
  change: PreviewableChangeRecord,
  targets: readonly HTMLElement[],
  requestedValue: string,
): PreviewResult {
  if (targets.length === 0) return verifyPreview(null, change.property, requestedValue);
  const shown = targets.map((target) => getElementComputedStyle(target).getPropertyValue(change.property));
  const placeOf = placeReader(change.property, requestedValue);
  const checked = new Map<string | Element, Set<string>>();
  let firstApplied: PreviewResult | null = null;
  for (const [index, target] of targets.entries()) {
    const place = placeOf(target);
    const key = `${target.tagName}\u0000${shown[index]!}`;
    let seen = checked.get(place);
    if (!seen) checked.set(place, seen = new Set());
    if (seen.has(key)) continue;
    const result = verifyPreview(target, change.property, requestedValue);
    if (result.status === "conflict") return result;
    seen.add(key);
    firstApplied ??= result;
  }
  return firstApplied!;
}
