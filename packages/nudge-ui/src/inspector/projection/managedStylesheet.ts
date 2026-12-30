import { getElementComputedStyle } from "../runtime/domRealm.ts";
import { easingProperties } from "../runtime/transitions.ts";
import { notifyBrowserStylesheetChange } from "../inspection/browserCssInspectionRegistry.ts";
import type { StyleRuleContext } from "../changes/editModel.ts";
import { escapeAttrValue, escapeCssString } from "./cssEscapes.ts";
import { adoptStylesheet, allowsStyleElements, getAdoptedStylesheet, releaseAdoptedStylesheet } from "../runtime/ownedStylesheets.ts";
import { boostManagedStylesheet, managedStylesheetTargets } from "./managedSpecificity.ts";
import { invalidateOwnedStyleResolution } from "../tokens/resolution/cssomCollector.ts";

export { escapeAttrValue, escapeCssString } from "./cssEscapes.ts";
export type { StyleRuleContext } from "../changes/editModel.ts";

export interface StyleRule {
  selector: string;
  declarations: Record<string, string>;
  context?: StyleRuleContext;
}

export type PreviewConflictReason = "higher-specificity" | "inline-style" | "important" | "animation" | "transition" | "target-missing" | "token-drift";

export interface PreviewResult {
  requestedValue: string;
  computedValue: string;
  status: "applied" | "conflict";
  reason?: PreviewConflictReason;
}

const SHEET_ID = "nudge-ui-styles";

const adoptedCss = new WeakMap<Document, string>();

function managedSheet(doc: Document): CSSStyleSheet | null {
  return (doc.getElementById(SHEET_ID) as HTMLStyleElement | null)?.sheet ?? getAdoptedStylesheet(doc, SHEET_ID);
}

const PAGE_STYLESHEET = "style, link[rel~='stylesheet']";

function isPageStylesheet(node: Node): boolean {
  if (node.nodeType !== node.ELEMENT_NODE) return false;
  const element = node as Element;
  return element.matches(PAGE_STYLESHEET) && !element.hasAttribute("data-nudge-ui");
}

function bringsPageStylesheet(node: Node): boolean {
  if (node.nodeType !== node.ELEMENT_NODE) return false;
  return isPageStylesheet(node) || Array.from((node as Element).querySelectorAll(PAGE_STYLESHEET)).some(isPageStylesheet);
}

function changesPageCss(record: MutationRecord): boolean {
  if (record.type === "characterData") return record.target.parentNode !== null && isPageStylesheet(record.target.parentNode);
  if (record.type === "attributes") return isPageStylesheet(record.target);
  return isPageStylesheet(record.target) || Array.from(record.addedNodes).some(bringsPageStylesheet);
}

function isTopLevel(doc: Document, element: Element): boolean {
  const parent = element.parentElement;
  return parent === doc.head || parent === doc.body || parent === doc.documentElement;
}

/** The managed style element follows every page stylesheet; moving it re-parses it, so selectors are raised again. */
function keepManagedSheetLast(doc: Document): boolean {
  const managed = doc.getElementById(SHEET_ID);
  if (!managed) return false;
  const last = Array.from(doc.querySelectorAll(PAGE_STYLESHEET)).filter(isPageStylesheet).at(-1);
  const follows = !last || !(managed.compareDocumentPosition(last) & managed.DOCUMENT_POSITION_FOLLOWING);
  if (follows && isTopLevel(doc, managed)) return false;
  if (!last) {
    doc.head.appendChild(managed);
    return true;
  }
  let anchor: Element = last;
  while (anchor.parentElement && !isTopLevel(doc, anchor)) anchor = anchor.parentElement;
  anchor.after(managed);
  return true;
}

const managedElements = new WeakMap<Document, HTMLStyleElement>();

function restoreManagedElement(doc: Document): boolean {
  const managed = managedElements.get(doc);
  if (!managed || managed.isConnected || doc.getElementById(SHEET_ID)) return false;
  doc.head.appendChild(managed);
  return true;
}

interface PageGuard {
  watchTargets(): void;
  dispose(): void;
}

const pageGuards = new WeakMap<Document, PageGuard>();

function changesSelectorMatching(record: MutationRecord): boolean {
  const name = record.attributeName;
  if (!name || name === "style" || name === "data-cid" || name === "data-src" || name === "data-cprops" || name === "data-cstyle") return false;
  return !name.startsWith("data-nudge-ui");
}

function addsPageElements(record: MutationRecord): boolean {
  return record.type === "childList" && Array.from(record.addedNodes).some((node) => node.nodeType === node.ELEMENT_NODE
    && !(node as Element).hasAttribute("data-nudge-ui"));
}

const MAX_WATCHED_ELEMENTS = 400;

/**
 * Page CSS that arrives after an edit, such as a lazily loaded chunk, can land after the managed sheet or outrank the
 * boost the edit was written with. So can page state: a class, `data-state` or `aria-*` attribute that an edited
 * element or one of its ancestors gains later, or an edited element that mounts later, can make a stronger rule match.
 * Once per frame after any of these, the managed sheet moves back to the end and is raised again. Only the edited
 * elements and their ancestors are watched for attributes; rules a library adds with `insertRule`, as Emotion and
 * styled-components do in production, make no mutation and fire no load, so they are only seen at the next projection.
 */
function guardPage(doc: Document): PageGuard | null {
  const existing = pageGuards.get(doc);
  if (existing) return existing;
  const view = doc.defaultView;
  const Observer = view?.MutationObserver;
  if (!view || !Observer || !doc.documentElement) return null;
  let scheduled = false;
  let cssChanged = false;
  let stateChanged = false;
  let elementsAdded = false;
  let watched = new Set<Element>();
  const stateObserver = new Observer((records) => {
    if (records.some(changesSelectorMatching)) {
      stateChanged = true;
      schedule();
    }
  });
  const watchTargets = (): boolean => {
    const sheet = managedSheet(doc);
    const next = new Set<Element>();
    if (sheet) {
      for (const target of managedStylesheetTargets(doc, sheet)) {
        for (let current: Element | null = target; current && !next.has(current); current = current.parentElement) next.add(current);
        if (next.size >= MAX_WATCHED_ELEMENTS) break;
      }
    }
    const gained = [...next].some((element) => !watched.has(element));
    if (!gained && next.size === watched.size) return false;
    stateObserver.disconnect();
    for (const element of next) stateObserver.observe(element, { attributes: true });
    watched = next;
    return gained;
  };
  const settle = (): void => {
    scheduled = false;
    const reread = cssChanged;
    if (reread) invalidateOwnedStyleResolution(doc);
    const retarget = elementsAdded && watchTargets();
    const remeasure = reread || stateChanged || retarget;
    cssChanged = false;
    stateChanged = false;
    elementsAdded = false;
    const restored = restoreManagedElement(doc);
    const moved = keepManagedSheetLast(doc) || restored;
    const sheet = managedSheet(doc);
    const boosted = (remeasure || moved) && sheet ? boostManagedStylesheet(doc, sheet) : false;
    if (moved || boosted) notifyBrowserStylesheetChange(doc);
  };
  const frameScheduler = view;
  function schedule(): void {
    if (scheduled) return;
    scheduled = true;
    if (typeof frameScheduler.requestAnimationFrame === "function") frameScheduler.requestAnimationFrame(settle);
    else queueMicrotask(settle);
  }
  const observer = new Observer((records) => {
    if (managedElements.get(doc)?.isConnected === false) {
      schedule();
    }
    if (records.some(changesPageCss)) {
      cssChanged = true;
      schedule();
    } else if (records.some((record) => record.attributeName === "data-src" || addsPageElements(record))) {
      elementsAdded = true;
      schedule();
    }
  });
  observer.observe(doc.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["href", "media", "disabled", "rel", "data-src"],
  });
  const onLoad = (event: Event): void => {
    if (event.target instanceof view.Node && isPageStylesheet(event.target)) {
      cssChanged = true;
      schedule();
    }
  };
  doc.addEventListener("load", onLoad, true);
  const guard: PageGuard = {
    watchTargets: () => void watchTargets(),
    dispose: () => {
      observer.disconnect();
      stateObserver.disconnect();
      doc.removeEventListener("load", onLoad, true);
    },
  };
  pageGuards.set(doc, guard);
  return guard;
}

function releasePageCssGuard(doc: Document): void {
  pageGuards.get(doc)?.dispose();
  pageGuards.delete(doc);
}

export function writeManagedStylesheet(doc: Document, css: string): void {
  const guard = css ? guardPage(doc) : null;
  if (!css) releasePageCssGuard(doc);
  if (!allowsStyleElements(doc)) {
    const adopted = getAdoptedStylesheet(doc, SHEET_ID);
    if (adopted && adoptedCss.get(doc) === css && doc.adoptedStyleSheets.includes(adopted)) return;
    const sheet = adoptStylesheet(doc, SHEET_ID, css);
    if (sheet) boostManagedStylesheet(doc, sheet);
    guard?.watchTargets();
    adoptedCss.set(doc, css);
    notifyBrowserStylesheetChange(doc);
    return;
  }
  let el = doc.getElementById(SHEET_ID) as HTMLStyleElement | null;
  if (el?.textContent === css) return;
  if (!el) {
    el = doc.createElement("style");
    el.id = SHEET_ID;
    el.setAttribute("data-nudge-ui", "managed");
    doc.head.appendChild(el);
  }
  managedElements.set(doc, el);
  el.textContent = css;
  keepManagedSheetLast(doc);
  if (el.sheet) boostManagedStylesheet(doc, el.sheet);
  guard?.watchTargets();
  notifyBrowserStylesheetChange(doc);
}

function buildDeclarationsBody(declarations: Record<string, string>): string {
  const parts: string[] = [];
  for (const [property, value] of Object.entries(declarations)) {
    const safeValue = String(value ?? "");
    const safeProperty = String(property ?? "");
    if (!safeProperty || !safeValue) continue;
    parts.push(`${safeProperty}: ${safeValue};`);
  }
  return parts.join(" ");
}

function buildRuleText(rule: StyleRule): string {
  const body = buildDeclarationsBody(rule.declarations);
  if (!body) return "";
  let text = `${rule.selector} { ${body} }`;
  for (const wrapper of [...(rule.context?.wrappers ?? [])].reverse()) {
    text = `@${wrapper.kind} ${wrapper.params} { ${text} }`;
  }
  return text;
}

export function rulesToCssText(rules: StyleRule[]): string {
  const lines: string[] = [];
  for (const rule of rules) {
    const text = buildRuleText(rule);
    if (text) lines.push(text);
  }
  return lines.join("\n");
}

function commaListIncludes(value: string, property: string): boolean {
  return value.split(",").map((part) => part.trim()).some((part) => part === "all" || part === property);
}

function hasImportantAuthorRule(el: HTMLElement, property: string): boolean {
  const StyleRule = el.ownerDocument.defaultView?.CSSStyleRule;
  if (!StyleRule) return false;
  const managed = managedSheet(el.ownerDocument);
  for (const sheet of Array.from(el.ownerDocument.styleSheets)) {
    if (sheet === managed) continue;
    let rules: CSSRuleList;
    try { rules = sheet.cssRules; } catch { continue; }
    for (const rule of Array.from(rules)) {
      if (!(rule instanceof StyleRule)) continue;
      try {
        if (el.matches(rule.selectorText) && rule.style.getPropertyPriority(property) === "important") return true;
      } catch { }
    }
  }
  return false;
}

export function verifyPreview(el: HTMLElement | null, property: string, requestedValue: string): PreviewResult {
  if (!el || !el.isConnected) {
    return { requestedValue, computedValue: "", status: "conflict", reason: "target-missing" };
  }
  const computed = getElementComputedStyle(el);
  const computedValue = computed.getPropertyValue(property).trim();
  const doc = el.ownerDocument;
  const probe = doc.createElement(property.startsWith("--") ? "span" : el.tagName.toLowerCase());
  probe.setAttribute("data-nudge-ui", "value-probe");
  probe.style.setProperty(property, requestedValue);
  const longhands = Array.from(probe.style);
  probe.style.setProperty("position", "fixed", "important");
  probe.style.setProperty("visibility", "hidden", "important");
  probe.removeAttribute("id");
  if (property.startsWith("--")) el.appendChild(probe);
  else el.parentElement?.insertBefore(probe, el.nextSibling);
  if (!probe.isConnected) doc.body.appendChild(probe);
  const expectedValue = getElementComputedStyle(probe).getPropertyValue(property).trim() || requestedValue.trim();
  probe.remove();
  if (computedValue === expectedValue) {
    return easingProperties(el).some((name) => longhands.includes(name))
      ? { requestedValue, computedValue, status: "conflict", reason: "animation" }
      : { requestedValue, computedValue, status: "applied" };
  }
  // An out-of-flow probe computes `min-width: auto` as `0px`, unlike a flex or grid item.
  if ((property === "min-width" || property === "min-height") && requestedValue.trim() === "auto" && computedValue === "auto") {
    return { requestedValue, computedValue, status: "applied" };
  }

  let reason: PreviewConflictReason = "higher-specificity";
  if (el.style.getPropertyPriority(property) === "important" || hasImportantAuthorRule(el, property)) reason = "important";
  else if (el.style.getPropertyValue(property)) reason = "inline-style";
  else if (typeof el.getAnimations === "function" && el.getAnimations().some((animation) => animation.playState !== "finished")) reason = "animation";
  else {
    const transitionProperty = computed.transitionProperty || el.style.transitionProperty;
    const transitionDuration = computed.transitionDuration || el.style.transitionDuration;
    if (commaListIncludes(transitionProperty, property) && transitionDuration !== "0s" && transitionDuration !== "") reason = "transition";
  }
  return { requestedValue, computedValue, status: "conflict", reason };
}

export function removeManagedSheet(doc: Document = document): void {
  releasePageCssGuard(doc);
  managedElements.delete(doc);
  doc.getElementById(SHEET_ID)?.remove();
  releaseAdoptedStylesheet(doc, SHEET_ID);
  adoptedCss.delete(doc);
  notifyBrowserStylesheetChange(doc);
}
