import type { ResolvedProperty } from "../../css/model/index.ts";
import type { SelectionProperty } from "../inspection/selectionProperty.ts";
import { isCalcExpression } from "../../css/value-semantics/index.ts";
import type { TokenValueInterpretation } from "../../css/value-semantics/tokenInterpretation.ts";

export function isExpressionRow(row: ResolvedProperty | null): boolean {
  return Boolean(row && (row.capability === "raw"
    || row.capability === "composite"
    || row.modifiers?.some((modifier) => modifier.kind === "alpha")
    || row.color?.isExpression));
}

/** The token a color field names. A color mixed from a token is not that token, unless the mix only sets its opacity. */
export function colorFieldToken(color: TokenValueInterpretation): { activeTokenName: string | null; attributionTokens?: string[] } {
  return color.color.isExpression && !color.opacity
    ? { activeTokenName: null, attributionTokens: color.tokens.map((token) => token.name) }
    : { activeTokenName: color.tokenName };
}

export interface ActiveTokenInput {
  readonly row: ResolvedProperty | null;
  readonly selectedProperty?: SelectionProperty | null;
  readonly mixed: boolean;
  readonly authored?: string;
  readonly override?: string | null;
}

export function deriveActiveTokenName(input: ActiveTokenInput): string | null {
  const { row, selectedProperty, mixed, authored = "", override } = input;
  if (mixed) return null;
  if (override) return override;
  if (isExpressionRow(row) || isCalcExpression(authored)) return null;
  if (selectedProperty) {
    return selectedProperty.token.kind === "common" ? selectedProperty.token.name : null;
  }
  return row?.tokenName ?? null;
}

export function isComputedExpression(value: string): boolean {
  return /\b(?:var|calc|min|max|clamp|env)\s*\(/i.test(value);
}
