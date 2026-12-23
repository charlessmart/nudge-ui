import { changeKey } from "../changes/model.ts";
import type { StructuralChange } from "../changes/structuralTypes.ts";
import { isElementChange, type ChangeRecord } from "../changes/types.ts";
import { scopeRuntimeIds } from "../runtime/staticHtmlRuntimeIdentity.ts";
import type { DraftContents } from "./model.ts";

/** Live drafts used to be stored one per page. An edit from one of those keeps the page it was made on. */
export function adoptPageEdit<T extends ChangeRecord | StructuralChange>(edit: T, page: string): T {
  return { ...scopeRuntimeIds(edit, page), page };
}

/** An element can carry one instance id, so edits to the same instance from two pages have to share it. */
function shareInstanceIds(older: DraftContents, newer: DraftContents): ChangeRecord[] {
  const ids = new Map(older.changes.filter(isElementChange).flatMap(({ instanceOverride }) =>
    instanceOverride ? [[JSON.stringify(instanceOverride.target), instanceOverride.id]] : []));
  return newer.changes.map((change) => {
    if (!isElementChange(change) || !change.instanceOverride) return change;
    const id = ids.get(JSON.stringify(change.instanceOverride.target));
    return id === undefined ? change : { ...change, instanceOverride: { ...change.instanceOverride, id } };
  });
}

/** When two pages edited the same property of the same element, the draft stored last wins. */
export function foldPageDrafts(older: DraftContents, newer: DraftContents): DraftContents {
  const incoming = shareInstanceIds(older, newer);
  const replaced = new Set(incoming.map(changeKey));
  return {
    changes: [...older.changes.filter((change) => !replaced.has(changeKey(change))), ...incoming],
    structuralChanges: [...older.structuralChanges, ...newer.structuralChanges],
  };
}
