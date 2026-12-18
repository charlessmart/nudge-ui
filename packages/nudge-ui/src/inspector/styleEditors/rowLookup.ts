import type { ResolvedProperty } from "../../css/model/index.ts";

export function findTokenRow(
  rows: readonly ResolvedProperty[],
  property: string,
): ResolvedProperty | null {
  return rows.find((row) => row.property === property) ?? null;
}

export function metadataFor(row: ResolvedProperty | null | undefined) {
  return row?.sourceProperty
    ? { sourceProperty: row.sourceProperty, sourceAuthoredValue: row.authored ?? row.declaredValue }
    : undefined;
}
