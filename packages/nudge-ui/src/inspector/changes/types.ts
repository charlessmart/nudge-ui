import type { TokenEntry } from "../../css/model/index.ts";
import type { ComponentChangeRecord } from "../componentSemantics/types.ts";
import type { VariantScope } from "../componentSemantics/variantMarkers.ts";
import type {
  ComponentStep,
  EditScope,
  RenderedInstanceOverride,
  StyleRuleContext,
  TextContentChangeRecord,
} from "./editModel.ts";

export interface RuntimeElementEvidence {
  reason?: "runtime-created" | "unannotated";
  tagName: string;
  text: string | null;
  props: string | null;
  ariaLabel: string | null;
  domPath?: string | null;
  elementId?: string | null;
  trail?: readonly ComponentStep[];
}

export interface SourceElementEvidence {
  tagName: string;
  props: string | null;
  text?: string | null;
  ariaLabel?: string | null;
  domPath?: string | null;
  elementId?: string | null;
}

export interface InlineStyleSource {
  kind: "literal" | "expression" | "opaque";
  property?: string;
  source: string;
}

export interface ElementChangeRecord {
  kind?: "element";
  cid: string;
  file: string;
  line: number;
  column?: number;
  selector: string;
  property: string;
  sourceProperty?: string;
  /** Best-effort CSSOM serialization; not an exact source-text quote. */
  sourceAuthoredValue?: string;
  /** Set when the element writes the property inline; its preview needs `!important` to win. */
  inlineSource?: InlineStyleSource;
  oldToken: TokenEntry | null;
  newToken: TokenEntry | null;
  rawValue?: string;
  oldRawValue?: string;
  source: { file: string; line: number; component: string };
  runtimeEvidence?: RuntimeElementEvidence;
  sourceEvidence?: SourceElementEvidence;
  scope?: EditScope;
  sourceInstanceCount?: number;
  instanceOverride?: RenderedInstanceOverride;
  state?: "base" | "hover" | "active" | "focus" | "focus-visible" | "disabled";
  /** States whose own rule sets this property; a base edit leaves them their value, as editing the base rule in source would. */
  preservedStates?: Array<"hover" | "active" | "focus" | "focus-visible" | "disabled">;
  /** Limits a source-site edit to the component variant it names; absent edits apply to every variant. */
  variantScope?: VariantScope;
  /** The `file:line:column` of the use that an edit to a component was made on. */
  pushedFrom?: string;
  /** The live page this was edited on; one list holds the edits of every page. */
  page?: string;
}

export interface TokenChangeRecord {
  kind: "token";
  page?: string;
  tokenName: string;
  file: string;
  line: number;
  selector: string;
  property: string;
  rawValue: string;
  oldRawValue: string;
  important: boolean;
  context: StyleRuleContext;
  contextLabel: string;
  source: { file: string; line: number; component: string };
  cid?: undefined;
  oldToken?: null;
  newToken?: null;
  scope?: undefined;
}

export type ChangeRecord =
  | ElementChangeRecord
  | TokenChangeRecord
  | ComponentChangeRecord
  | TextContentChangeRecord;

export type PreviewableChangeRecord = ElementChangeRecord | TokenChangeRecord;

export function isTokenChange(change: ChangeRecord): change is TokenChangeRecord {
  return change.kind === "token";
}

export function isComponentChange(change: ChangeRecord): change is ComponentChangeRecord {
  return change.kind === "component-prop";
}

export function isTextContentChange(change: ChangeRecord): change is TextContentChangeRecord {
  return change.kind === "text-content";
}

export function isElementChange(change: ChangeRecord): change is ElementChangeRecord {
  return !isTokenChange(change) && !isComponentChange(change) && !isTextContentChange(change);
}

export function isPreviewableChange(
  change: ChangeRecord,
): change is PreviewableChangeRecord {
  return isElementChange(change) || isTokenChange(change);
}

export type { ComponentChangeRecord } from "../componentSemantics/types.ts";
export type {
  TextBindingEvidence,
  TextContentChangeRecord,
  TextProjectionScope,
  TextProjectionSourceSite,
  TextProjectionTarget,
} from "./editModel.ts";
export {
  isTextContentChangeListValue,
  isTextContentChangeValue,
  isTextProjectionTargetValue,
} from "./editModel.ts";
