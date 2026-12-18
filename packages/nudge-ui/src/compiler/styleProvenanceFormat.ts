// Parser-free, so the inspector can read `data-cstyle` without bundling the compiler.

export const STYLE_PROVENANCE_ATTRIBUTE = "data-cstyle";

export type StyleProvenanceKind = "literal" | "expression";

export interface StyleProvenance {
  props: Record<string, [StyleProvenanceKind, string, string]>;
  opaque: string[];
}

export function parseStyleProvenance(value: string | null | undefined): StyleProvenance | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== "object" || parsed === null) return null;
    const { props, opaque } = parsed as Partial<StyleProvenance>;
    if (typeof props !== "object" || props === null || !Array.isArray(opaque)) return null;
    return { props, opaque: opaque.filter((entry): entry is string => typeof entry === "string") };
  } catch {
    return null;
  }
}
