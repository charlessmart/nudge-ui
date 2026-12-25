import type { TokenEntry, TokenOrigin } from "../model/index.ts";

export type DialectName = "tailwind-v3" | "tailwind-v4" | "vanilla-extract";

export interface DialectClassReading {
  readonly properties: readonly string[];
  readonly tokenCssName: string;
  readonly expression: string;
  readonly alpha?: string;
}

/** What a dialect can see of one element's winning declaration. */
export interface DialectDeclarationContext {
  readonly classNames: readonly string[];
  /** The element's own winning value for a custom property, before var() substitution. */
  readonly ownProperty: (name: string) => string | undefined;
  /** The resolved value of a catalog token. */
  readonly tokenValue: (cssName: string) => string | undefined;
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
  /** The declaration as its author meant it, where the generated one only names internal properties. */
  readDeclaration?(property: string, value: string, context: DialectDeclarationContext): string | null;
  sourceForm?(token: Pick<TokenEntry, "name" | "cssName">, property: string): string | null;
}
