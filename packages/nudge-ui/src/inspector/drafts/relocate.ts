import type { InvocationRef, RenderedInstanceRef } from "../changes/editModel.ts";
import type { StructuralChange, WrappedElement } from "../changes/structuralTypes.ts";
import { isComponentChange, isTextContentChange, isTokenChange, type ChangeRecord } from "../changes/types.ts";
import { parseDataSrc } from "../selection/resolveSelection.ts";
import type { DraftContents } from "./model.ts";

/** Old source position to new source position, both written as `file:line:column`. */
export type SourceMoves = ReadonlyMap<string, string>;

function movedSite(site: string, moves: SourceMoves): string {
  return moves.get(site) ?? site;
}

function movedInvocation(invocation: InvocationRef, moves: SourceMoves): InvocationRef {
  return { ...invocation, callsiteId: movedSite(invocation.callsiteId, moves) };
}

export function relocateRef(ref: RenderedInstanceRef, moves: SourceMoves): RenderedInstanceRef {
  const { invocation, callsites } = ref.locator;
  return {
    sourceSite: { ...ref.sourceSite, src: movedSite(ref.sourceSite.src, moves) },
    locator: {
      ...ref.locator,
      ...(invocation ? { invocation: movedInvocation(invocation, moves) } : {}),
      ...(callsites ? { callsites: callsites.map((site) => movedSite(site, moves)) } : {}),
    },
  };
}

const SELECTOR_SITE = /\[data-src="([^"\\]*)"\]/;

export function relocateChange(change: ChangeRecord, moves: SourceMoves): ChangeRecord {
  if (isTokenChange(change)) return change;
  if (isComponentChange(change)) {
    const callsiteId = moves.get(change.target.callsiteId);
    const parsed = callsiteId === undefined ? null : parseDataSrc(callsiteId);
    return callsiteId === undefined || !parsed ? change
      : { ...change, target: { ...change.target, callsiteId, line: parsed.line, column: parsed.column } };
  }
  const site = SELECTOR_SITE.exec(change.selector)?.[1]
    ?? (isTextContentChange(change) ? change.target.sourceSite.src : `${change.file}:${change.line}:${change.column}`);
  const src = moves.get(site);
  const parsed = src === undefined ? null : parseDataSrc(src);
  const selector = src === undefined ? change.selector
    : change.selector.replaceAll(`[data-src="${site}"]`, () => `[data-src="${src}"]`);
  if (isTextContentChange(change)) {
    return {
      ...change,
      selector,
      target: { ...change.target, sourceSite: { ...change.target.sourceSite, src: movedSite(change.target.sourceSite.src, moves) } },
      ...(parsed ? { source: { ...change.source, line: parsed.line, column: parsed.column } } : {}),
      ...(change.evidence ? { evidence: { ...change.evidence, callsiteId: movedSite(change.evidence.callsiteId, moves) } } : {}),
    };
  }
  return {
    ...change,
    selector,
    ...(parsed ? {
      line: parsed.line,
      ...(change.column === undefined ? {} : { column: parsed.column }),
      source: { ...change.source, line: parsed.line },
    } : {}),
    ...(change.instanceOverride
      ? { instanceOverride: { ...change.instanceOverride, target: relocateRef(change.instanceOverride.target, moves) } } : {}),
  };
}

function relocateWrapped(element: WrappedElement, moves: SourceMoves): WrappedElement {
  return {
    ...element,
    target: relocateRef(element.target, moves),
    ...(element.site === undefined ? {} : { site: movedSite(element.site, moves) }),
  };
}

function relocateContainer<T extends { parent: RenderedInstanceRef; childrenOf?: InvocationRef }>(container: T, moves: SourceMoves): T {
  return {
    ...container,
    parent: relocateRef(container.parent, moves),
    ...(container.childrenOf ? { childrenOf: movedInvocation(container.childrenOf, moves) } : {}),
  };
}

export function relocateStructuralChange(change: StructuralChange, moves: SourceMoves): StructuralChange {
  switch (change.kind) {
    case "delete": return { ...change, target: relocateRef(change.target, moves) };
    case "move": {
      const { before } = change.destination;
      return {
        ...change,
        target: relocateRef(change.target, moves),
        source: relocateContainer(change.source, moves),
        destination: { ...relocateContainer(change.destination, moves), before: before && relocateRef(before, moves) },
      };
    }
    case "wrap": return { ...relocateContainer(change, moves), targets: change.targets.map((element) => relocateWrapped(element, moves)) };
    case "unwrap": return {
      ...relocateContainer(change, moves),
      target: relocateRef(change.target, moves),
      children: change.children.map((element) => relocateWrapped(element, moves)),
    };
  }
}

/** Returns the same object when nothing in it moved. */
export function relocateContents(contents: DraftContents, moves: SourceMoves): DraftContents {
  const next: DraftContents = {
    changes: contents.changes.map((change) => relocateChange(change, moves)),
    structuralChanges: contents.structuralChanges.map((change) => relocateStructuralChange(change, moves)),
  };
  return JSON.stringify(next) === JSON.stringify(contents) ? contents : next;
}
