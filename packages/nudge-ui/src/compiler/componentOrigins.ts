import { identifier, isNode, parseModule, type SyntaxNode } from "./ast.ts";
import type { ComponentIds } from "./callsiteRecords.ts";
import { importedExport, readImportBindings, type ImportedExport } from "./importBindings.ts";
import { componentIdentity } from "./sourcePaths.ts";

export interface ProjectModules {
  resolve(specifier: string, importer: string): Promise<string | null>;
  /** Changes whenever the file does; null when there is no such file. */
  stamp(id: string): string | null;
  read(id: string): string | null;
  isProjectSource(id: string): boolean;
  sourcePath(id: string): string;
}

export interface ComponentTracer {
  /**
   * Finds the file that defines each component a module imports, so one that comes through a barrel file is still known
   * as itself. A name that cannot be followed is left out.
   */
  trace(imported: ReadonlyMap<string, ImportedExport>, importer: string, modules: ProjectModules): Promise<ComponentIds>;
}

/** An export declared in its own module has no source. */
interface ExportOrigin {
  readonly source: string | null;
  readonly name: string;
}

interface KnownModule {
  readonly stamp: string;
  readonly named: ReadonlyMap<string, ExportOrigin>;
  readonly stars: readonly string[];
  readonly targets: Map<string, Promise<string | null>>;
}

interface Traced {
  readonly componentId: string | null;
  /** The answer holds until one of these changes. */
  readonly files: ReadonlyMap<string, string>;
}

/** A barrel file can re-export hundreds of modules, so each is read once and again only after it changes. */
export function createComponentTracer(): ComponentTracer {
  const known = new Map<string, KnownModule>();
  const answers = new Map<string, Traced>();

  function moduleAt(id: string, modules: ProjectModules): KnownModule | null {
    const stamp = modules.stamp(id);
    if (stamp === null) return null;
    const kept = known.get(id);
    if (kept?.stamp === stamp) return kept;
    const code = modules.read(id);
    const ast = code === null ? null : parseModule(code);
    if (!ast) return null;
    const module = { stamp, ...readExports(ast), targets: new Map<string, Promise<string | null>>() };
    known.set(id, module);
    return module;
  }

  async function target(module: KnownModule, id: string, specifier: string, modules: ProjectModules): Promise<string | null> {
    const resolving = module.targets.get(specifier);
    if (resolving) {
      const kept = await resolving;
      if (kept === null || modules.stamp(kept) !== null) return kept;
    }
    const resolved = resolveQuietly(modules, specifier, id);
    module.targets.set(specifier, resolved);
    return resolved;
  }

  async function traceExport(id: string, exportName: string, modules: ProjectModules, visited: Map<string, string>): Promise<Traced | null> {
    const module = moduleAt(id, modules);
    const visit = `${id}\0${exportName}`;
    if (!module || visited.has(visit)) return null;
    visited.set(visit, module.stamp);
    const here = (traced: Traced | null): Traced | null =>
      traced && { ...traced, files: new Map([...traced.files, [id, module.stamp]]) };

    const [root = "", ...members] = exportName.split(".");
    const origin = module.named.get(root);
    if (origin) {
      const name = [origin.name, ...members].filter(Boolean).join(".");
      if (origin.source === null) return here({ componentId: componentIdentity(modules.sourcePath(id), name), files: new Map() });
      const next = await target(module, id, origin.source, modules);
      if (!next) return null;
      if (!modules.isProjectSource(next)) return here(fromPackage(origin.source, name));
      return here(await traceExport(next, name, modules, visited));
    }

    if (root === "default") return null;
    const packages: string[] = [];
    for (const star of module.stars) {
      const next = await target(module, id, star, modules);
      if (!next) continue;
      if (!modules.isProjectSource(next)) {
        packages.push(star);
        continue;
      }
      const found = await traceExport(next, exportName, modules, visited);
      if (found) return here(found);
    }
    return packages.length === 1 ? here(fromPackage(packages[0]!, exportName)) : null;
  }

  async function traceImport({ source, exportName }: ImportedExport, id: string | null, modules: ProjectModules): Promise<string | null> {
    if (!id) return null;
    if (!modules.isProjectSource(id)) return fromPackage(source, exportName)?.componentId ?? null;
    const question = `${id}\0${exportName}`;
    const kept = answers.get(question);
    if (kept && [...kept.files].every(([file, stamp]) => modules.stamp(file) === stamp)) return kept.componentId;
    const visited = new Map<string, string>();
    const answer = await traceExport(id, exportName, modules, visited) ?? {
      componentId: null,
      files: new Map([...visited].map(([visit, stamp]) => [visit.slice(0, visit.indexOf("\0")), stamp])),
    };
    answers.set(question, answer);
    return answer.componentId;
  }

  return {
    async trace(imported, importer, modules) {
      const targets = new Map<string, Promise<string | null>>();
      const traced = await Promise.all([...imported].map(async ([name, reference]) => {
        const resolving = targets.get(reference.source) ?? resolveQuietly(modules, reference.source, importer);
        targets.set(reference.source, resolving);
        return [name, await traceImport(reference, await resolving, modules)] as const;
      }));
      return Object.fromEntries(traced.filter((entry): entry is readonly [string, string] => entry[1] !== null));
    },
  };
}

async function resolveQuietly(modules: ProjectModules, specifier: string, importer: string): Promise<string | null> {
  try {
    return await modules.resolve(specifier, importer);
  } catch {
    return null;
  }
}

function fromPackage(source: string, exportName: string): Traced | null {
  return source.startsWith(".") ? null : { componentId: componentIdentity(source, exportName), files: new Map() };
}

function readExports(ast: SyntaxNode): Pick<KnownModule, "named" | "stars"> {
  const program = isNode(ast.program) ? ast.program : ast;
  const body = (program.body as SyntaxNode[] | undefined) ?? [];
  const imports = readImportBindings(ast);
  const declared = new Set(body.flatMap((statement) =>
    declaredNames(isNode(statement.declaration) ? statement.declaration : statement)));
  const named = new Map<string, ExportOrigin>();
  const stars: string[] = [];

  const originOf = (local: string): ExportOrigin => {
    const binding = declared.has(local) ? undefined : imports.get(local);
    return binding ? { source: binding.source, name: binding.exportName ?? "" } : { source: null, name: local };
  };

  for (const statement of body) {
    const source = isNode(statement.source) ? String(statement.source.value ?? "") : null;
    if (statement.type === "ExportAllDeclaration" && source) stars.push(source);
    if (statement.type === "ExportDefaultDeclaration") {
      const name = defaultExportName(statement.declaration, declared, imports);
      named.set("default", name ? originOf(name) : { source: null, name: "default" });
    }
    if (statement.type !== "ExportNamedDeclaration") continue;
    if (isNode(statement.declaration)) {
      for (const name of declaredNames(statement.declaration)) named.set(name, { source: null, name });
    }
    for (const specifier of (statement.specifiers as SyntaxNode[] | undefined) ?? []) {
      const exported = identifier(specifier.exported);
      if (!exported) continue;
      const local = identifier(specifier.local);
      if (source) named.set(exported, { source, name: local ?? "" });
      else if (local) named.set(exported, originOf(local));
    }
  }
  return { named, stars };
}

/** `export default memo(Card)` is still Card. */
function defaultExportName(
  declaration: unknown,
  declared: ReadonlySet<string>,
  imports: ReadonlyMap<string, unknown>,
): string | null {
  if (!isNode(declaration)) return null;
  if (declaration.type === "Identifier") return identifier(declaration);
  if (declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration") return identifier(declaration.id);
  if (declaration.type !== "CallExpression") return null;
  for (const argument of (declaration.arguments as SyntaxNode[] | undefined) ?? []) {
    const name = argument.type === "CallExpression"
      ? defaultExportName(argument, declared, imports)
      : argument.type === "Identifier" ? identifier(argument) : null;
    if (name && /^[A-Z]/.test(name) && (declared.has(name) || imports.has(name))) return name;
  }
  return null;
}

function declaredNames(declaration: SyntaxNode): string[] {
  if (declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration") {
    const name = identifier(declaration.id);
    return name ? [name] : [];
  }
  if (declaration.type !== "VariableDeclaration") return [];
  return ((declaration.declarations as SyntaxNode[] | undefined) ?? []).flatMap(({ id }) => patternNames(id));
}

function patternNames(pattern: unknown): string[] {
  if (!isNode(pattern)) return [];
  if (pattern.type === "Identifier") return [identifier(pattern) ?? ""];
  if (pattern.type !== "ObjectPattern") return [];
  return ((pattern.properties as SyntaxNode[] | undefined) ?? []).flatMap(({ value }) => patternNames(value));
}
