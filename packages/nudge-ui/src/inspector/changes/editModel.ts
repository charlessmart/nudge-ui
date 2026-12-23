import type { TokenContextWrapper } from "../../css/model/index.ts";

export type EditScope = "source-site" | "rendered-instance";

export interface SourceSiteRef {
  cid: string;
  src: string;
}

/** One component on the way up from an element that React drew. */
export interface ComponentStep {
  /** displayName or function name; null when the build removed it. */
  readonly name: string | null;
  /** Short hash of the component function's source text, stable for one build. */
  readonly hash: string;
  /** React keys, from this component's own down to the element or to the next step. They say which item of a list this is. */
  readonly keys: readonly string[];
  /** Host elements from this component's output down to the element or to the next step, as "tag:index>tag:key". */
  readonly path: string;
  /** Where this component stands among its siblings, so two of the same component side by side differ. */
  readonly slot: string;
}

export function isComponentTrail(value: unknown): value is readonly ComponentStep[] {
  return Array.isArray(value) && value.every((step) => isRecord(step)
    && (step.name === null || typeof step.name === "string")
    && Array.isArray(step.keys) && step.keys.every((key) => typeof key === "string")
    && typeof step.hash === "string" && typeof step.path === "string" && typeof step.slot === "string");
}

/** Deliberately free of DOM references and generated node ids; each document resolves it independently. */
export interface RenderedInstanceRef {
  sourceSite: SourceSiteRef;
  locator: {
    kind: "evidence";
    occurrence: number;
    props: string | null;
    text: string | null;
    ariaLabel?: string | null;
    tagName?: string;
    domPath?: string | null;
    elementId?: string | null;
    trail?: readonly ComponentStep[];
    /** Present only when evidence alone cannot tell identical outputs apart. */
    invocation?: InvocationRef;
    /** Where the components it is the root of are used, nearest first. All uses of a shared component draw their element from the same line. */
    callsites?: readonly string[];
    /** Nothing else on the page came from the same line, so its line and call sites identify it on every page, whatever it says there. */
    unique?: true;
  };
}

export interface InvocationRef {
  callsiteId: string;
  componentName: string;
}

export function isInvocationRef(value: unknown): value is InvocationRef {
  return isRecord(value)
    && hasOnlyKeys(value, ["callsiteId", "componentName"])
    && typeof value.callsiteId === "string" && value.callsiteId.length > 0 && value.callsiteId.length <= 1024
    && typeof value.componentName === "string" && value.componentName.length > 0 && value.componentName.length <= 256;
}

export function isPageValue(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === "string" && value.length <= 4096);
}

export interface RenderedInstanceOverride {
  id: string;
  target: RenderedInstanceRef;
}

export interface StyleRuleContext {
  wrappers?: TokenContextWrapper[];
}

export function isRenderedInstanceRef(value: unknown): value is RenderedInstanceRef {
  if (!isRecord(value) || !hasOnlyKeys(value, ["sourceSite", "locator"])) return false;
  const source = value.sourceSite;
  const locator = value.locator;
  if (!isRecord(source)
    || !hasOnlyKeys(source, ["cid", "src"])
    || typeof source.cid !== "string"
    || typeof source.src !== "string"
    || !isRecord(locator)
    || !hasOnlyKeys(locator, ["kind", "occurrence", "props", "text", "ariaLabel", "tagName", "domPath", "elementId", "trail", "invocation", "callsites", "unique"])) return false;
  return locator.kind === "evidence"
    && isNonNegativeSafeInteger(locator.occurrence)
    && (typeof locator.props === "string" || locator.props === null)
    && (typeof locator.text === "string" || locator.text === null)
    && (locator.ariaLabel === undefined || typeof locator.ariaLabel === "string" || locator.ariaLabel === null)
    && (locator.tagName === undefined || typeof locator.tagName === "string")
    && (locator.domPath === undefined || typeof locator.domPath === "string" || locator.domPath === null)
    && (locator.elementId === undefined || typeof locator.elementId === "string" || locator.elementId === null)
    && (locator.trail === undefined || isComponentTrail(locator.trail))
    && (locator.invocation === undefined || isInvocationRef(locator.invocation))
    && (locator.callsites === undefined || (Array.isArray(locator.callsites) && locator.callsites.every((site) => typeof site === "string")))
    && (locator.unique === undefined || locator.unique === true);
}

export function isRenderedInstanceOverride(value: unknown): value is RenderedInstanceOverride {
  return isRecord(value)
    && hasOnlyKeys(value, ["id", "target"])
    && typeof value.id === "string"
    && isRenderedInstanceRef(value.target);
}

export function isStyleRuleContextValue(value: unknown): value is StyleRuleContext {
  if (!isRecord(value) || !hasOnlyKeys(value, ["wrappers"])) return false;
  const wrappers = value.wrappers;
  return wrappers === undefined || (Array.isArray(wrappers) && wrappers.every((wrapper) => {
    if (!isRecord(wrapper) || !hasOnlyKeys(wrapper, ["kind", "params"])) return false;
    return (wrapper.kind === "media"
      || wrapper.kind === "supports"
      || wrapper.kind === "scope"
      || wrapper.kind === "layer")
      && typeof wrapper.params === "string";
  }));
}

export type TextProjectionSourceSite = SourceSiteRef;

export interface TextProjectionTarget {
  sourceSite: TextProjectionSourceSite;
  occurrence: number;
  props: string | null;
  ariaLabel: string | null;
  beforeText: string;
  tagName?: string;
  elementId?: string | null;
  domPath?: string | null;
  trail?: readonly ComponentStep[];
  textNodePath?: readonly number[];
}

export type TextProjectionScope = EditScope;

export interface TextBindingEvidence {
  callsiteId: string;
  componentName: string;
  property: string;
  mountedCount: number;
}

export interface TextContentChangeRecord {
  kind: "text-content";
  property?: undefined;
  id: string;
  target: TextProjectionTarget;
  source: { file: string; line: number; column: number; component: string };
  selector: string;
  before: string;
  after: string;
  authoredAs: "literal" | "expression" | "unknown";
  scope?: TextProjectionScope;
  evidence?: TextBindingEvidence;
  page?: string;
}

export function isTextProjectionTargetValue(value: unknown): value is TextProjectionTarget {
  if (!isRecord(value)
    || !hasOnlyKeys(value, ["sourceSite", "occurrence", "props", "ariaLabel", "beforeText", "textNodePath", "tagName", "elementId", "domPath", "trail"])) {
    return false;
  }
  const occurrence = value.occurrence;
  const props = value.props;
  const ariaLabel = value.ariaLabel;
  const beforeText = value.beforeText;
  const textNodePath = value.textNodePath;
  if (!isNonNegativeSafeInteger(occurrence)
    || (typeof props !== "string" && props !== null)
    || (typeof ariaLabel !== "string" && ariaLabel !== null)
    || typeof beforeText !== "string"
    || (value.tagName !== undefined && typeof value.tagName !== "string")
    || (value.elementId !== undefined && value.elementId !== null && typeof value.elementId !== "string")
    || (value.domPath !== undefined && value.domPath !== null && typeof value.domPath !== "string")
    || (value.trail !== undefined && !isComponentTrail(value.trail))
    || (textNodePath !== undefined
      && (!Array.isArray(textNodePath)
        || textNodePath.length === 0
        || !textNodePath.every(isNonNegativeSafeInteger)))) {
    return false;
  }
  const source = value.sourceSite;
  return isRecord(source)
    && hasOnlyKeys(source, ["cid", "src"])
    && typeof source.cid === "string"
    && source.cid.length > 0
    && typeof source.src === "string"
    && source.src.length > 0;
}

export function isTextContentChangeValue(value: unknown): value is TextContentChangeRecord {
  if (!isRecord(value)
    || !hasOnlyKeys(value, ["kind", "id", "target", "source", "selector", "before", "after", "authoredAs", "scope", "evidence", "page"])
    || !isPageValue(value.page)) {
    return false;
  }
  if (value.kind !== "text-content"
    || typeof value.id !== "string" || value.id.length === 0
    || typeof value.selector !== "string" || value.selector.length === 0
    || typeof value.before !== "string"
    || typeof value.after !== "string"
    || (value.authoredAs !== "literal" && value.authoredAs !== "expression" && value.authoredAs !== "unknown")) {
    return false;
  }

  const source = value.source;
  if (!isRecord(source)
    || !hasOnlyKeys(source, ["file", "line", "column", "component"])
    || typeof source.file !== "string" || source.file.length === 0
    || !isNonNegativeSafeInteger(source.line)
    || !isNonNegativeSafeInteger(source.column)
    || typeof source.component !== "string" || source.component.length === 0) {
    return false;
  }

  if (value.scope !== undefined
    && value.scope !== "source-site"
    && value.scope !== "rendered-instance") return false;

  if (value.evidence !== undefined) {
    const evidence = value.evidence;
    if (!isRecord(evidence)
      || !hasOnlyKeys(evidence, ["callsiteId", "componentName", "property", "mountedCount"])
      || typeof evidence.callsiteId !== "string" || evidence.callsiteId.length === 0
      || typeof evidence.componentName !== "string" || evidence.componentName.length === 0
      || typeof evidence.property !== "string" || evidence.property.length === 0
      || !isNonNegativeSafeInteger(evidence.mountedCount)) return false;
  }

  return isTextProjectionTargetValue(value.target)
    && value.target.beforeText === value.before;
}

export function isTextContentChangeListValue(value: unknown): value is TextContentChangeRecord[] {
  if (!Array.isArray(value) || !value.every(isTextContentChangeValue)) return false;
  return new Set(value.map((change) => change.id)).size === value.length;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
