import type {
  TokenCatalogDiagnostic,
  TokenDefinition,
  TokenEntry,
} from "../../../css/model/index.ts";

export type {
  TokenCatalogDiagnostic,
  TokenContext,
  TokenContextWrapper,
  TokenContextWrapperKind,
  TokenDeclaration,
  TokenDefinition,
  TokenEntry,
} from "../../../css/model/index.ts";

export const tokenTable: Record<string, TokenEntry> = {};

export const tokenCatalog: TokenDefinition[] = [];
export const tokenDiagnostics: TokenCatalogDiagnostic[] = [];

export const tokenGeneration: string = "";

export default tokenTable;
