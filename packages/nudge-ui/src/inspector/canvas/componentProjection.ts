import { isElementChange, type ChangeRecord } from "../changes/types.ts";
import { scopeSelectorToVariant } from "../componentSemantics/variantMarkers.ts";
import { componentsTarget, targetKey } from "../drafts/model.ts";

const SOURCE_SITE_SELECTOR = /^\[data-cid="(?:[^"\\]|\\.)*"\]\[data-src="((?:[^"\\]|\\.)*)"\](.*)$/s;

export const COMPONENTS_DRAFT_ID = targetKey(componentsTarget());

/** Definition-site rules must also match the compiler's data-nudge-def marker on the definition root. */
export function rewriteSourceSiteSelector(selector: string): string {
  const match = SOURCE_SITE_SELECTOR.exec(selector);
  if (!match) return selector;
  const [, src, rest] = match;
  return `:is([data-src="${src}"], [data-nudge-def="${src}"])${rest}`;
}

export function shareableComponentChanges(changes: readonly ChangeRecord[]): ChangeRecord[] {
  return changes.flatMap((change) => {
    if (!isElementChange(change) || change.scope === "rendered-instance" || change.instanceOverride) return [];
    const selector = rewriteSourceSiteSelector(change.selector);
    return [{ ...change, selector: change.variantScope ? scopeSelectorToVariant(selector, change.variantScope) : selector }];
  });
}

export function scopeVariantChanges(changes: readonly ChangeRecord[]): ChangeRecord[] {
  return changes.map((change) => isElementChange(change) && change.variantScope && change.scope !== "rendered-instance"
    ? { ...change, selector: scopeSelectorToVariant(change.selector, change.variantScope) }
    : change);
}
