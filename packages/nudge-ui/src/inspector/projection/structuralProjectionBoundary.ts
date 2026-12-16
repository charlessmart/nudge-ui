import { isInvocationRef, isRenderedInstanceRef } from "../changes/editModel.ts";
import type {
  StructuralChange,
  StructuralDelete,
  StructuralMove,
  StructuralProjectionReason,
  StructuralProjectionReport,
  StructuralUnwrap,
  StructuralWrap,
  WrappedElement,
} from "../changes/structuralTypes.ts";

export function isStructuralProjectionReport(value: unknown): value is StructuralProjectionReport {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  if (!hasOnlyKeys(candidate, ["changeId", "status", "reason"])
    || typeof candidate.changeId !== "string") return false;
  const status = candidate.status;
  if (status !== "applied" && status !== "missing" && status !== "ambiguous" && status !== "overridden") return false;
  const reason = candidate.reason;
  if (reason !== undefined && !isStructuralProjectionReason(reason)) return false;
  return status === "applied" ? reason === undefined : reason !== undefined;
}

export function isStructuralDelete(value: unknown): value is StructuralDelete {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  if (!hasOnlyKeys(candidate, ["id", "kind", "target", "route", "state"])) return false;
  return candidate.kind === "delete"
    && typeof candidate.id === "string"
    && (candidate.route === undefined || isRoute(candidate.route))
    && (candidate.state === undefined || isStateKey(candidate.state))
    && isRenderedInstanceRef(candidate.target);
}

function isStateKey(value: unknown): boolean {
  return typeof value === "string" && value.length > 0 && value.length <= 4096;
}

function isRoute(value: unknown): boolean {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && url.hash === "";
  } catch {
    return false;
  }
}

export function isStructuralMove(value: unknown): value is StructuralMove {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  if (!hasOnlyKeys(candidate, ["id", "kind", "target", "source", "destination", "presentation"]) || candidate.kind !== "move"
    || typeof candidate.id !== "string" || !isRenderedInstanceRef(candidate.target)) return false;
  if (!candidate.source || typeof candidate.source !== "object"
    || !candidate.destination || typeof candidate.destination !== "object"
    || !candidate.presentation || typeof candidate.presentation !== "object") return false;
  const source = candidate.source as Record<string, unknown>;
  const destination = candidate.destination as Record<string, unknown>;
  const presentation = candidate.presentation as Record<string, unknown>;
  return hasOnlyKeys(source, ["parent", "childrenOf"])
    && isRenderedInstanceRef(source.parent)
    && (source.childrenOf === undefined || isInvocationRef(source.childrenOf))
    && hasOnlyKeys(destination, ["parent", "before", "childrenOf"])
    && isRenderedInstanceRef(destination.parent)
    && (destination.before === null || isRenderedInstanceRef(destination.before))
    && (destination.childrenOf === undefined || isInvocationRef(destination.childrenOf))
    && hasOnlyKeys(presentation, ["sourceParentTag", "destinationParentTag", "fromIndex", "toIndex"])
    && typeof presentation.sourceParentTag === "string"
    && typeof presentation.destinationParentTag === "string"
    && Number.isSafeInteger(presentation.fromIndex) && (presentation.fromIndex as number) >= 0
    && Number.isSafeInteger(presentation.toIndex) && (presentation.toIndex as number) >= 0;
}

const MAX_WRAPPED_ELEMENTS = 500;

function isWrappedElement(value: unknown): value is WrappedElement {
  if (!value || typeof value !== "object") return false;
  // SAFETY: a non-null object; every field read below is validated before use.
  const candidate = value as Record<string, unknown>;
  return hasOnlyKeys(candidate, ["target", "name", "site"])
    && isRenderedInstanceRef(candidate.target)
    && typeof candidate.name === "string" && candidate.name.length > 0 && candidate.name.length <= 256
    && (candidate.site === undefined
      || (typeof candidate.site === "string" && candidate.site.length > 0 && candidate.site.length <= 1024));
}

export function isStructuralWrap(value: unknown): value is StructuralWrap {
  if (!value || typeof value !== "object") return false;
  // SAFETY: a non-null object; every field read below is validated before use.
  const candidate = value as Record<string, unknown>;
  if (!hasOnlyKeys(candidate, ["id", "kind", "targets", "parent", "parentTag", "childrenOf"])) return false;
  return candidate.kind === "wrap"
    && typeof candidate.id === "string" && candidate.id.length > 0
    && Array.isArray(candidate.targets)
    && candidate.targets.length > 0 && candidate.targets.length <= MAX_WRAPPED_ELEMENTS
    && candidate.targets.every(isWrappedElement)
    && isRenderedInstanceRef(candidate.parent)
    && typeof candidate.parentTag === "string" && candidate.parentTag.length > 0 && candidate.parentTag.length <= 256
    && (candidate.childrenOf === undefined || isInvocationRef(candidate.childrenOf));
}

export function isStructuralUnwrap(value: unknown): value is StructuralUnwrap {
  if (!value || typeof value !== "object") return false;
  // SAFETY: a non-null object; every field read below is validated before use.
  const candidate = value as Record<string, unknown>;
  if (!hasOnlyKeys(candidate, ["id", "kind", "target", "targetTag", "children", "parent", "parentTag"])) return false;
  return candidate.kind === "unwrap"
    && typeof candidate.id === "string" && candidate.id.length > 0
    && isRenderedInstanceRef(candidate.target)
    && isTagName(candidate.targetTag)
    && Array.isArray(candidate.children)
    && candidate.children.length > 0 && candidate.children.length <= MAX_WRAPPED_ELEMENTS
    && candidate.children.every(isWrappedElement)
    && isRenderedInstanceRef(candidate.parent)
    && isTagName(candidate.parentTag);
}

function isTagName(value: unknown): boolean {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

export function isStructuralChange(value: unknown): value is StructuralChange {
  return isStructuralDelete(value) || isStructuralMove(value) || isStructuralWrap(value) || isStructuralUnwrap(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function isStructuralProjectionReason(value: unknown): value is StructuralProjectionReason {
  return value === "target"
    || value === "source-parent"
    || value === "destination-parent"
    || value === "anchor"
    || value === "illegal-destination"
    || value === "react-override";
}
