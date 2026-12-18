import type { TokenEntry, TokenOrigin } from "../model/index.ts";

export type DialectName = "tailwind-v3" | "tailwind-v4" | "vanilla-extract";

export interface DialectClassReading {
  readonly properties: readonly string[];
  readonly tokenCssName: string;
  readonly expression: string;
  readonly alpha?: string;
}

export interface StylingDialect {
  readonly name: DialectName;
  readonly label: string;
  detectStylesheet?(css: string): boolean;
  readonly tokenOrigin: TokenOrigin;
  readonly literalTokens: boolean;
  readonly declaredOnPage: boolean;
  isInternalProperty?(name: string): boolean;
  readClass?(className: string): DialectClassReading | null;
  sourceForm?(token: Pick<TokenEntry, "name" | "cssName">, property: string): string | null;
}
