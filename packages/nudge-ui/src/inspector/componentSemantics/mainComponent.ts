import { DEFINITION_ATTRIBUTE } from "../../compiler/identityAttributes.ts";
import { inCascadeOrder, isMainComponentEdit, mergeChange } from "../changes/model.ts";
import { isElementChange, type ChangeRecord, type ElementChangeRecord } from "../changes/types.ts";
import { commitDraftContents, getActiveDraftChanges } from "../drafts/store.ts";
import { getRenderedInstanceOverride } from "../projection/renderedInstance.ts";
import { getNudgeUiRuntimeConfig } from "../runtime/runtimeConfig.ts";
import { parseDataSrc } from "../selection/resolveSelection.ts";
import type { SelectedElement } from "../selection/selectionStore.ts";
import { componentSiteSelector, isComponentSheet } from "../selection/sourceSite.ts";
import { selectorForInteractionState } from "../shell/styleState.ts";
import { editableComponentTargets } from "./index.ts";
import type { ComponentContract } from "./types.ts";
import type { VariantScope } from "./variantMarkers.ts";

/** The component that draws a selected element for the place that uses it. */
export function mainComponentOf({ domElement, componentTargets, cid }: SelectedElement): ComponentContract | null {
  const file = parseDataSrc(domElement.getAttribute(DEFINITION_ATTRIBUTE) ?? "")?.file;
  if (file === undefined || isComponentSheet(domElement.ownerDocument)) return null;
  const used = editableComponentTargets(componentTargets).find(({ contract }) => contract.file === file);
  if (used) return used.contract;
  const written = getNudgeUiRuntimeConfig().componentContracts.filter((contract) => contract.file === file);
  return written.length === 1 ? written[0]! : written.find(({ name }) => name === cid) ?? null;
}

/** The edits to an element that its component does not have, because they are for this use of it. */
export function editsToThisUse(element: HTMLElement, changes: readonly ChangeRecord[]): ElementChangeRecord[] {
  const use = element.getAttribute("data-src");
  const definition = element.getAttribute(DEFINITION_ATTRIBUTE);
  if (!definition || use === definition) return [];
  const override = getRenderedInstanceOverride(element)?.id;
  return changes.filter((change): change is ElementChangeRecord => {
    if (!isElementChange(change) || isMainComponentEdit(change)) return false;
    return change.scope === "rendered-instance"
      ? override !== undefined && change.instanceOverride?.id === override
      : `${change.file}:${change.line}:${change.column}` === use;
  });
}

/** Makes the edits to one use of a component edits to the component, or to one variant of it. */
export function pushToMainComponent(element: HTMLElement, component: ComponentContract, variantScope: VariantScope | null): boolean {
  const definition = element.getAttribute(DEFINITION_ATTRIBUTE) ?? "";
  const site = parseDataSrc(definition);
  const pushedFrom = element.getAttribute("data-src") ?? "";
  const { changes, structuralChanges } = getActiveDraftChanges();
  const edits = editsToThisUse(element, changes);
  if (!site || edits.length === 0) return false;
  const pushed = inCascadeOrder(edits).map(({ scope: _scope, instanceOverride: _override, sourceInstanceCount: _count, page: _page, runtimeEvidence: _evidence, ...edit }): ElementChangeRecord => ({
    ...edit,
    ...site,
    cid: component.name,
    selector: selectorForInteractionState(componentSiteSelector(definition), edit.state ?? "base"),
    source: { file: site.file, line: site.line, component: component.name },
    sourceEvidence: { tagName: element.localName, props: null },
    scope: "source-site",
    pushedFrom,
    ...(variantScope ? { variantScope } : {}),
  }));
  const moved = new Set<ChangeRecord>(edits);
  return commitDraftContents(pushed.reduce<ChangeRecord[]>(mergeChange, changes.filter((change) => !moved.has(change))), structuralChanges);
}
