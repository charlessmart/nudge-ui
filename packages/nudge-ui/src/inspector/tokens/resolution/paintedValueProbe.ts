/** Normalizes token values without a page probe, which would restyle every `:has()` selector. */
import { getElementComputedStyle } from "../../runtime/domRealm.ts";

export const PROBE_ROOT = "attribution-probe-root";
const probeRoots = new WeakMap<Document, ShadowRoot>();
const probes = new WeakMap<ShadowRoot, HTMLElement>();

const NUMBER = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)`;
const HEX_COLOR = /^#[\da-f]{3,8}$/i;
const COLOR_FUNCTION = new RegExp(String.raw`^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\((?:\s*(?:${NUMBER}(?:%|deg)?|none|[,/]))+\s*\)$`, "i");
const ABSOLUTE_NUMBER = new RegExp(`^${NUMBER}(?:px|rem)?$`, "i");
const SINGLE_VARIABLE = /^var\(\s*(--[\w-]+)\s*\)$/;
const ELEMENT_DEPENDENT_PROPERTY = /^(?:border|outline|column-rule)(?!.*(?:color|radius)$)/;
const ZERO_LENGTH = /^[-+]?0*\.?0+(?:px|rem)?$/;
const ABSOLUTE_LENGTH = new RegExp(`^${NUMBER}(?:px|rem)$`, "i");
const TIME_PROPERTY = /^(?:transition|animation)-(?:duration|delay)$/;
const TIME = new RegExp(`^${NUMBER}m?s$`, "i");
const EASING_PROPERTY = /^(?:transition|animation)-timing-function$/;
const EASING = new RegExp(String.raw`^(?:linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|cubic-bezier\((?:\s*(?:${NUMBER}|,))+\s*\))$`, "i");

function topLevelParts(value: string): string[] | null {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index <= value.length; index += 1) {
    const char = value[index];
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    if (depth < 0) return null;
    if (index === value.length || (depth === 0 && (char === "," || char === " " || char === "\t" || char === "\n"))) {
      if (index > start) parts.push(value.slice(start, index));
      start = index + 1;
    }
  }
  return depth === 0 ? parts : null;
}

const FIXED_KEYWORD = /^(?:none|transparent|white|black|inset)$/i;
const FONT_FAMILY_LIST = /^[\w\s"',-]+$/;
const FONT_WEIGHT_KEYWORD = /^(?:normal|bold)$/i;

export function isContextFreeValue(property: string, value: string): boolean {
  if (value.length === 0 || value.length > 240) return false;
  if (property === "font-family") return FONT_FAMILY_LIST.test(value);
  if (property === "font-weight" && FONT_WEIGHT_KEYWORD.test(value)) return true;
  // A number is relative to the font size, and a border without a style has no width.
  if (property === "line-height") return ABSOLUTE_LENGTH.test(value);
  if (ELEMENT_DEPENDENT_PROPERTY.test(property)) return property.endsWith("width") && ZERO_LENGTH.test(value);
  if (TIME_PROPERTY.test(property)) return TIME.test(value);
  if (EASING_PROPERTY.test(property)) return EASING.test(value);
  const parts = topLevelParts(value);
  return parts !== null && parts.length > 0
    && parts.every((part) => HEX_COLOR.test(part) || ABSOLUTE_NUMBER.test(part) || COLOR_FUNCTION.test(part) || FIXED_KEYWORD.test(part));
}

const FIXED_INITIAL_PROPERTY = /^(?:(?:padding|margin)(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?|(?:row-|column-)?gap|border(?:-(?:top|bottom|start|end)-(?:left|right|start|end))?-radius|opacity|z-index|box-shadow|background-color|background-image)$/;

export function registerPaintedValueProbeRoot(doc: Document, root: ShadowRoot): () => void {
  probeRoots.set(doc, root);
  return () => {
    probes.get(root)?.remove();
    probes.delete(root);
    if (probeRoots.get(doc) === root) probeRoots.delete(doc);
  };
}

/** In a canvas frame, which has no panel to put it in. Adding it restyles the page once, instead of on every read. */
function probeRootFor(doc: Document): ShadowRoot | null {
  const existing = probeRoots.get(doc);
  if (existing?.isConnected) return existing;
  if (doc === globalThis.document || !doc.defaultView || !doc.documentElement) return existing ?? null;
  const host = doc.createElement("div");
  host.setAttribute("data-nudge-ui", PROBE_ROOT);
  host.style.setProperty("display", "none", "important");
  doc.documentElement.appendChild(host);
  const root = host.attachShadow({ mode: "open" });
  probeRoots.set(doc, root);
  return root;
}

function probeFor(root: ShadowRoot): HTMLElement {
  const existing = probes.get(root);
  if (existing?.isConnected) return existing;
  const probe = root.ownerDocument.createElement("div");
  probe.setAttribute("data-nudge-ui", "attribution-probe");
  // A transition would report the value it starts from.
  probe.style.cssText = "display: none !important; transition: none !important; animation: none !important;";
  root.appendChild(probe);
  probes.set(root, probe);
  return probe;
}

const UNREGISTERED_SENTINEL = "nudge-ui-unregistered";

function isTypedCustomProperty(probe: HTMLElement, property: string): boolean {
  probe.style.setProperty(property, UNREGISTERED_SENTINEL);
  const computed = getElementComputedStyle(probe).getPropertyValue(property).trim();
  probe.style.removeProperty(property);
  return computed !== UNREGISTERED_SENTINEL;
}

export function contextFreePaintedValue(el: HTMLElement, property: string, declaredValue: string): string | null {
  const doc = el.ownerDocument;
  const name = SINGLE_VARIABLE.exec(declaredValue)?.[1];
  const context = el.parentElement ?? doc.body;
  const root = name && context ? probeRootFor(doc) : null;
  if (!name || !context || !root) return null;
  const contextStyle = getElementComputedStyle(context);
  const tokenValue = contextStyle.getPropertyValue(name).trim();
  const probe = probeFor(root);
  if (property.startsWith("--")) {
    // An untyped custom property computes to the substituted text itself, and an undefined token leaves it inheriting.
    if (isTypedCustomProperty(probe, property)) return null;
    return tokenValue || contextStyle.getPropertyValue(property).trim();
  }
  // A token the parent does not define is invalid on a sibling, however the element itself defines it.
  const value = tokenValue || (FIXED_INITIAL_PROPERTY.test(property) ? "initial" : "");
  if (value !== "initial" && !isContextFreeValue(property, value)) return null;
  probe.style.setProperty(property, value, "important");
  const normalized = getElementComputedStyle(probe).getPropertyValue(property).trim();
  probe.style.removeProperty(property);
  return normalized;
}
