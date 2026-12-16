import type { RenderedInstanceRef } from "./editModel.ts";
import { isElementChange, type ElementChangeRecord } from "./types.ts";
import type { StructuralChange } from "./structuralTypes.ts";
import type { DraftContents } from "../drafts/model.ts";
import { sourceSiteSelector } from "../selection/sourceSite.ts";

/**
 * A wrapper exists only in the preview until the agent writes it, so its identity tags name the wrap that created it
 * rather than a source location (ADR-0058). Every document derives the same tags from the change id, which lets the
 * wrapper be selected, styled and used as a move destination like any traced element.
 */
export const WRAPPER_CID = "nudge-ui-wrapper";
/** How the inspector names a wrapper the agent has not written yet. */
export const WRAPPER_LABEL = "New wrapper";
const WRAPPER_SOURCE_PREFIX = "nudge-ui:wrapper:";
const WRAPPER_SOURCE_IN_SELECTOR = /\[data-src="nudge-ui:wrapper:([^"\\]+)"\]/;

export function wrapperSource(wrapId: string): string {
  return `${WRAPPER_SOURCE_PREFIX}${wrapId}`;
}

export function isWrapperSource(src: string | null | undefined): src is string {
  return typeof src === "string" && src.startsWith(WRAPPER_SOURCE_PREFIX) && src.length > WRAPPER_SOURCE_PREFIX.length;
}

export function wrapIdFromSource(src: string | null | undefined): string | null {
  return isWrapperSource(src) ? src.slice(WRAPPER_SOURCE_PREFIX.length) : null;
}

/** The same selector a style edit made from the panel records, so a later edit merges with the wrap's own styles. */
export function wrapperSelector(wrapId: string): string {
  return sourceSiteSelector(WRAPPER_CID, wrapperSource(wrapId))!;
}

export function isWrapperRef(ref: RenderedInstanceRef): boolean {
  return ref.sourceSite.cid === WRAPPER_CID && isWrapperSource(ref.sourceSite.src);
}

export function wrapIdOfRef(ref: RenderedInstanceRef): string | null {
  return ref.sourceSite.cid === WRAPPER_CID ? wrapIdFromSource(ref.sourceSite.src) : null;
}

export function isWrapperElement(element: Element): boolean {
  return element.getAttribute("data-cid") === WRAPPER_CID && isWrapperSource(element.getAttribute("data-src"));
}

export function findWrapperElement(doc: Document, wrapId: string): HTMLElement | null {
  try {
    return doc.querySelector<HTMLElement>(wrapperSelector(wrapId));
  } catch {
    return null;
  }
}

/** The wrap whose wrapper a style record targets; null for every other element. Generated ids need no escaping. */
export function wrapIdOfStyleChange(change: Pick<ElementChangeRecord, "cid" | "selector">): string | null {
  if (change.cid !== WRAPPER_CID) return null;
  return WRAPPER_SOURCE_IN_SELECTOR.exec(change.selector)?.[1] ?? null;
}

export interface WrapperDeclaration {
  property: string;
  value: string;
  /** What a bare wrapper paints before this declaration. */
  oldRawValue: string;
}

/**
 * A style record for a wrapper that is created in the same commit, so it is keyed exactly as a later edit from the
 * panel would be and the two merge.
 */
export function wrapperStyleRecord(wrapId: string, declaration: WrapperDeclaration): ElementChangeRecord {
  return {
    cid: WRAPPER_CID,
    file: "",
    line: 0,
    column: 0,
    selector: wrapperSelector(wrapId),
    property: declaration.property,
    oldToken: null,
    newToken: null,
    rawValue: declaration.value,
    oldRawValue: declaration.oldRawValue,
    source: { file: "", line: 0, component: WRAPPER_CID },
    runtimeEvidence: wrapperEvidence(),
    state: "base",
    scope: "source-site",
    sourceInstanceCount: 1,
  };
}

/** A wrapper is a plain `div` with no copy of its own; its children are described by the wrap. */
export function wrapperEvidence(): NonNullable<ElementChangeRecord["runtimeEvidence"]> {
  return { reason: "runtime-created", tagName: "div", text: null, props: null, ariaLabel: null, domPath: null, elementId: null };
}

/** Every element a structural change addresses. */
export function structuralRefs(change: StructuralChange): RenderedInstanceRef[] {
  switch (change.kind) {
    case "delete": return [change.target];
    case "move": return [
      change.target,
      change.source.parent,
      change.destination.parent,
      ...(change.destination.before ? [change.destination.before] : []),
    ];
    case "wrap": return [change.parent, ...change.targets.map(({ target }) => target)];
    case "unwrap": return [change.target, change.parent, ...change.children.map(({ target }) => target)];
  }
}

export function referencesWrapper(change: StructuralChange, wrapIds: ReadonlySet<string>): boolean {
  return structuralRefs(change).some((ref) => {
    const wrapId = wrapIdOfRef(ref);
    return wrapId !== null && wrapIds.has(wrapId);
  });
}

/**
 * Removes wraps together with everything that only exists because of them: their wrappers' styles, changes that
 * address a removed wrapper, and wraps nested inside one.
 */
export function withoutWraps(contents: DraftContents, wrapIds: ReadonlySet<string>): DraftContents {
  const removed = new Set(wrapIds);
  let structuralChanges = [...contents.structuralChanges];
  for (;;) {
    const kept = structuralChanges.filter((change) => !removed.has(change.id) && !referencesWrapper(change, removed));
    for (const change of structuralChanges) {
      if (change.kind === "wrap" && !kept.includes(change)) removed.add(change.id);
    }
    if (kept.length === structuralChanges.length) break;
    structuralChanges = kept;
  }
  const changes = contents.changes.filter((change) => {
    const wrapId = isElementChange(change) ? wrapIdOfStyleChange(change) : null;
    return wrapId === null || !removed.has(wrapId);
  });
  return { changes, structuralChanges };
}
