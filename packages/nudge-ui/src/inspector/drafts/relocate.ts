import type { InvocationRef, RenderedInstanceRef } from "../changes/editModel.ts";
import type { StructuralChange, WrappedElement } from "../changes/structuralTypes.ts";
import { isComponentChange, isTextContentChange, isTokenChange, type ChangeRecord } from "../changes/types.ts";
import { fileOf, movedPosition, type CodeChange, type FileText } from "../runtime/codeVersions.ts";
import { parseDataSrc } from "../selection/resolveSelection.ts";
import type { DraftContents } from "./model.ts";

/** Says where the code at an old source position is now, both written as `file:line:column`. */
export interface SourceMoves {
  get(position: string): string | undefined;
}

/** Where an edit was when its code went missing. An agent often takes several saves to put something elsewhere. */
export interface LostPlace {
  readonly position: string;
  readonly text: FileText;
}

// Lost positions are stored with the edits, so they must not repeat after a restart.
let nextLost = Date.now();

/** Adds what these changes lose to `lost`, and takes out what they bring back. */
export function movesThrough(changes: ReadonlyMap<string, CodeChange>, lost: Map<string, LostPlace>): SourceMoves {
  const moves = new Map<string, string | undefined>();
  const find = (position: string): string | undefined => {
    const change = changes.get(fileOf(position));
    if (!change) return undefined;
    const gone = lost.get(position);
    const moved = gone ? movedPosition(gone.position, { before: gone.text, after: change.after }) : movedPosition(position, change);
    if (moved) {
      lost.delete(position);
      return moved;
    }
    if (/:0:\d+$/.test(position)) return undefined;
    // No element is ever on line 0, so the edit cannot land on another one. The compiler's site moves do the same.
    const nowhere = `${fileOf(position)}:0:${nextLost++}`;
    lost.set(nowhere, { position, text: change.before });
    return nowhere;
  };
  return {
    get(position) {
      if (!moves.has(position)) moves.set(position, find(position));
      return moves.get(position);
    },
  };
}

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
    : change.selector.replaceAll(`="${site}"]`, () => `="${src}"]`);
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
    ...(change.pushedFrom === undefined ? {} : { pushedFrom: movedSite(change.pushedFrom, moves) }),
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

/** Every file that these edits name a place in, whatever part of an edit does. */
export function filesIn(edits: unknown): ReadonlySet<string> {
  return new Set(Array.from(JSON.stringify(edits).matchAll(/(?<=")[^"\\]+:\d+:\d+(?=\\*")/g), ([position]) => fileOf(position)));
}

/** Returns the same object when nothing in it moved. */
export function relocateContents(contents: DraftContents, moves: SourceMoves): DraftContents {
  const next: DraftContents = {
    changes: contents.changes.map((change) => relocateChange(change, moves)),
    structuralChanges: contents.structuralChanges.map((change) => relocateStructuralChange(change, moves)),
  };
  return JSON.stringify(next) === JSON.stringify(contents) ? contents : next;
}
