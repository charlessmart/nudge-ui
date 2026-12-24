import { identifier, isNode, type SyntaxNode } from "./ast.ts";

export interface ImportBinding {
  readonly source: string;
  /** `default` for a default import, null for a namespace import. */
  readonly exportName: string | null;
}

export interface ImportedExport {
  readonly source: string;
  readonly exportName: string;
}

/** What a module imports, by local name, without its type-only imports. */
export function readImportBindings(ast: SyntaxNode): Map<string, ImportBinding> {
  const program = isNode(ast.program) ? ast.program : ast;
  const bindings = new Map<string, ImportBinding>();
  for (const statement of (program.body as SyntaxNode[] | undefined) ?? []) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type" || !isNode(statement.source)) continue;
    const source = String(statement.source.value ?? "");
    for (const specifier of (statement.specifiers as SyntaxNode[] | undefined) ?? []) {
      const local = identifier(specifier.local);
      if (!local || specifier.importKind === "type") continue;
      bindings.set(local, {
        source,
        exportName: specifier.type === "ImportDefaultSpecifier" ? "default" : identifier(specifier.imported),
      });
    }
  }
  return bindings;
}

/** The export behind a name: `Tabs.List` is `Tabs.List` of a named import, but `List` of a namespace import. */
export function importedExport(name: string, bindings: ReadonlyMap<string, ImportBinding>): ImportedExport | null {
  const [root = "", ...members] = name.split(".");
  const binding = bindings.get(root);
  if (!binding) return null;
  const exportName = [binding.exportName, ...members].filter(Boolean).join(".");
  return exportName ? { source: binding.source, exportName } : null;
}
