import type { ComponentContract } from "../../compiler/index.ts";
import type { ComponentFrameworkAdapter } from "./adapter.ts";


function normalizeRoot(root: string): string {
  return root.replace(/\\/g, "/").replace(/\/$/, "");
}

export function isSheetWrapperFile(framework: ComponentFrameworkAdapter, file: string, root: string): boolean {
  const normalizedRoot = normalizeRoot(root);
  const normalized = file.replace(/\\/g, "/");
  return framework.sheetWrapperFiles.some((name) => normalized === `${normalizedRoot}/${name}`);
}

export function suggestedSheetWrapperFile(framework: ComponentFrameworkAdapter): string {
  return framework.sheetWrapperFiles[0] ?? "nudge.sheet";
}

export function findSheetWrapperFile(
  framework: ComponentFrameworkAdapter,
  root: string,
  configured: string | undefined,
  exists: (file: string) => boolean,
): string | null {
  const join = (name: string): string => `${normalizeRoot(root)}/${name.replace(/^\.\//, "")}`;
  if (configured) {
    const file = configured.startsWith("/") ? configured : join(configured);
    return exists(file) ? file : null;
  }
  for (const name of framework.sheetWrapperFiles) {
    if (exists(join(name))) return join(name);
  }
  return null;
}

export interface SheetDefinitionInput {
  contracts: readonly ComponentContract[];
  componentSpecifier(contract: ComponentContract): string;
  wrapperSpecifier: string | null;
  wrapperPath: string;
}

export function serializeSheetDefinition(input: SheetDefinitionInput, indent = "  "): string[] {
  const loaders: string[] = [];
  const seen = new Set<string>();
  for (const contract of input.contracts) {
    if (seen.has(contract.componentId)) continue;
    seen.add(contract.componentId);
    loaders.push(
      `${indent}${indent}${JSON.stringify(contract.componentId)}: () => import(${JSON.stringify(input.componentSpecifier(contract))})`
        + `.then((m) => m[${JSON.stringify(contract.name)}] ?? m.default),`,
    );
  }
  return [
    `${indent}contracts: ${JSON.stringify(input.contracts)},`,
    `${indent}loaders: {`,
    ...loaders,
    `${indent}},`,
    `${indent}sheetWrapper: { file: ${JSON.stringify(input.wrapperPath)}, load: ${input.wrapperSpecifier
      ? `() => import(${JSON.stringify(input.wrapperSpecifier)}).then((m) => m.default ?? m.SheetWrapper ?? null)`
      : "null"} },`,
  ];
}
