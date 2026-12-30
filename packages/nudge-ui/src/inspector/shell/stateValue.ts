import { getActiveStyleState } from "./styleState.ts";
import { readInspectionSnapshot } from "../inspection/inspectionSnapshot.ts";
import { getElementComputedStyle } from "../runtime/domRealm.ts";

/** Chrome 159 reports `flex-start` and `flex-end` as `flow-start` and `flow-end`, which is not how anyone writes them. */
export function authoredKeyword(computed: string): string {
  return computed.replace(/^flow-(start|end)$/, "flex-$1");
}

export function getStateStyleValue(el: HTMLElement, property: string, fallback = ""): string {
  try {
    const state = getActiveStyleState();
    const hasLiveInteraction = [":hover", ":active", ":focus", ":focus-visible"].some((selector) => {
      try { return el.matches(selector); } catch { return false; }
    });
    if (state === "base" && !hasLiveInteraction) {
      return authoredKeyword(getElementComputedStyle(el).getPropertyValue(property).trim()) || fallback;
    }
    const rows = readInspectionSnapshot(el, state)?.properties ?? [];
    const row = rows.find((candidate) => candidate.property === property)
      ?? (property === "background-color" ? rows.find((candidate) => candidate.property === "background") : undefined);
    if (row?.resolvedValue) return authoredKeyword(row.resolvedValue);
    return authoredKeyword(getElementComputedStyle(el).getPropertyValue(property).trim()) || fallback;
  } catch {
    return fallback;
  }
}
