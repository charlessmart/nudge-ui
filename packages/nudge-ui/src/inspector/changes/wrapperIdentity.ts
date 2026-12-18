import type { RenderedInstanceRef } from "./editModel.ts";
import { isElementChange, type ElementChangeRecord } from "./types.ts";
import type { StructuralChange } from "./structuralTypes.ts";
import type { DraftContents } from "../drafts/model.ts";
import { sourceSiteSelector } from "../selection/sourceSite.ts";

export const WRAPPER_CID = "nudge-ui-wrapper";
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

export function wrapIdOfStyleChange(change: Pick<ElementChangeRecord, "cid" | "selector">): string | null {
  if (change.cid !== WRAPPER_CID) return null;
  return WRAPPER_SOURCE_IN_SELECTOR.exec(change.selector)?.[1] ?? null;
}

export interface WrapperDeclaration {
  property: string;
  value: string;
  oldRawValue: string;
}

/** A style record for a wrapper created in the same commit, keyed so a later panel edit merges with it. */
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

export function wrapperEvidence(): NonNullable<ElementChangeRecord["runtimeEvidence"]> {
  return { reason: "runtime-created", tagName: "div", text: null, props: null, ariaLabel: null, domPath: null, elementId: null };
}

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
