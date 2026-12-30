import { changeKey } from "../changes/model.ts";
import type { StructuralChange } from "../changes/structuralTypes.ts";
import { isElementChange, type ChangeRecord } from "../changes/types.ts";
import { scopeRuntimeIds } from "../runtime/staticHtmlRuntimeIdentity.ts";
import { NUDGE_UI_COMPONENTS_PATH } from "../../transport/routes.ts";
import { widenToComponentSite } from "../selection/sourceSite.ts";
import type { DraftContents } from "./model.ts";

/** Live drafts used to be stored one per page. An edit from one of those keeps the page it was made on. */
export function adoptPageEdit<T extends ChangeRecord | StructuralChange>(edit: T, page: string): T {
  return { ...scopeRuntimeIds(edit, page), page };
}

/** The target of edits to components, when they had a draft of their own. */
export interface OldComponentsTarget {
  readonly kind: "components";
}

export function isOldComponentsTarget(target: unknown): target is OldComponentsTarget {
  return !!target && typeof target === "object" && (target as Partial<OldComponentsTarget>).kind === "components";
}

export function adoptComponentsDraft({ changes, structuralChanges }: DraftContents): DraftContents {
  const page = NUDGE_UI_COMPONENTS_PATH;
  return {
    changes: changes.map((change) => isElementChange(change) && change.scope !== "rendered-instance" && change.file !== ""
      ? { ...change, selector: widenToComponentSite(change.selector) }
      : { ...change, page }),
    structuralChanges: structuralChanges.map((change) => ({ ...change, page })),
  };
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
