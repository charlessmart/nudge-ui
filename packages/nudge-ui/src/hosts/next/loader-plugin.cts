/** Turbopack runs this through a webpack LoaderRunner compatibility layer: the module itself must be the loader (hence CJS in .cts, `require`, no sourcemap — a map through `this.callback` corrupts Turbopack's pipeline). */

interface NudgeUiLoaderContext {
  resourcePath?: string;
  query?: string | Record<string, unknown>;
  getOptions?: () => Record<string, unknown>;
  callback?: (error: Error | null, content?: string | Buffer) => void;
  rootContext?: string;
  async?: () => (error: Error | null, content?: string | Buffer) => void;
  getResolve?: (options: Record<string, unknown>) => (
    context: string,
    request: string,
  ) => Promise<string>;
}

interface LoaderOptions {
  root?: string;
  sourceRoots?: readonly string[];
}

// SAFETY: `typeof import(...)` derives the shape from the module's declaration, so exports cannot drift.
const { markNextModule } = require("./loader.ts") as typeof import("./loader.ts");
// SAFETY: `typeof import(...)` derives the shape from the module's declaration, so exports cannot drift.
const { reactComponentFramework: framework } = require("../componentFramework/react.ts") as typeof import("../componentFramework/react.ts");
// SAFETY: `typeof import(...)` derives the shape from the module's declaration, so exports cannot drift.
const { projectModulesOnDisk } = require("../componentFramework/projectModules.ts") as typeof import("../componentFramework/projectModules.ts");
// SAFETY: A local require of the sibling repository-scope module, whose export shape is asserted by its own contract.
const { nudgeUiRepositoryPackagePattern } = require("./repositoryScope.ts") as {
  nudgeUiRepositoryPackagePattern: RegExp;
};

const nodePath = require("node:path");
const nodeFs = require("node:fs");

/** Compilers report canonical resourcePaths while the wrapper's root comes from `process.cwd()`, whose textual form can differ on symlinked paths (macOS /tmp vs /private/tmp); canonicalizing both keeps the sidecar's aggregation key identical. */
const canonicalRootCache = new Map<string, string>();
const canonicalFileCache = new Map<string, string>();
const componentTracer = framework.createComponentTracer();

function canonicalProjectRoot(root: string): string {
  const cached = canonicalRootCache.get(root);
  if (cached !== undefined) return cached;
  let realRoot = root;
  try {
    realRoot = nodeFs.realpathSync(root);
  } catch {
  }
  canonicalRootCache.set(root, realRoot);
  return realRoot;
}

function canonicalSourceFile(file: string): string {
  const cached = canonicalFileCache.get(file);
  if (cached !== undefined) return cached;
  let canonical = nodePath.resolve(file);
  try {
    canonical = nodeFs.realpathSync(file);
  } catch {
  }
  canonicalFileCache.set(file, canonical);
  return canonical;
}

function isInsideSourceRoot(file: string, root: string): boolean {
  const relativeFile = nodePath.relative(root, file);
  return relativeFile === ""
    || (relativeFile !== ".."
      && !relativeFile.startsWith(`..${nodePath.sep}`)
      && !nodePath.isAbsolute(relativeFile));
}

function postContracts(root: string, relativeFile: string, source: string): void {
  const contracts = framework.extractFileContracts(source, relativeFile).contracts;
  let port = 0;
  try {
    // SAFETY: The JSON.parse result is validated by the typeof/Array.isArray guards below before use.
    const raw = JSON.parse(
      nodeFs.readFileSync(nodePath.join(root, ".next", "nudge-ui-sidecar.json"), "utf8"),
    ) as { port?: number };
    port = typeof raw.port === "number" ? raw.port : 0;
  } catch {
    return;
  }
  if (!port) return;
  const body = JSON.stringify({ file: relativeFile, contracts });
  void fetch(`http://127.0.0.1:${port}/__nudge_ui__/contracts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  }).catch(() => {});
}

function readOptions(context: NudgeUiLoaderContext): LoaderOptions {
  if (typeof context.getOptions === "function") {
    // SAFETY: getOptions() is the loader API's own typed accessor for configure() options.
    return context.getOptions() as LoaderOptions;
  }
  // Older/Turbopack-subset contexts may expose webpack's legacy `query`.
  if (context.query && typeof context.query === "object") {
    // SAFETY: webpack's legacy `query` field carries the same options object as getOptions().
    return context.query as LoaderOptions;
  }
  return {};
}

function nudgeUiLoader(
  this: NudgeUiLoaderContext,
  source: string,
): string | undefined {
  // Defense-in-depth: `phase-production-build` skips every transform; other phases still transform for dev harnesses.
  if (process.env.NEXT_PHASE === "phase-production-build") {
    return source;
  }

  const options = readOptions(this);
  const moduleId = this.resourcePath ?? "";
  const root = options.root ?? this.rootContext;
  const canonicalRoot = canonicalProjectRoot(
    root ?? this.rootContext ?? nodePath.dirname(moduleId || process.cwd()),
  );
  const declaredSourceRoots = (options.sourceRoots ?? []).map(canonicalProjectRoot);
  const sourceRoots = [canonicalRoot, ...declaredSourceRoots];
  const matchedSourceRoot = (canonicalFile: string): string | null =>
    sourceRoots.find((sourceRoot) => isInsideSourceRoot(canonicalFile, sourceRoot)) ?? null;
  const isExplicitlyOwned = (canonicalFile: string): boolean =>
    declaredSourceRoots.some((sourceRoot) => isInsideSourceRoot(canonicalFile, sourceRoot));
  const isProjectSource = (resolvedId: string): boolean => {
    const canonicalFile = canonicalSourceFile(resolvedId);
    const normalized = canonicalFile.split("\\").join("/");
    if (normalized.includes("/node_modules/") || normalized.includes("/.next/")) return false;
    if (!matchedSourceRoot(canonicalFile)) return false;
    return isExplicitlyOwned(canonicalFile) || !nudgeUiRepositoryPackagePattern.test(canonicalFile);
  };
  // Identity paths stay project-root relative (never machine paths), matching the Vite adapter.
  const sourcePath = (resolvedId: string): string =>
    nodePath.relative(canonicalRoot, canonicalSourceFile(resolvedId)).split("\\").join("/");

  if (root && moduleId && isProjectSource(moduleId)) {
    try {
      postContracts(root, sourcePath(moduleId), source);
    } catch {
    }
  }

  const marked = markNextModule(source, moduleId, {
    root,
    instrumentComponents: isProjectSource(moduleId),
  });
  if (!marked) return source;

  const resolveImport = marked.imported.size > 0
    ? this.getResolve?.({
      dependencyType: "esm",
      extensions: [".tsx", ".ts", ".jsx", ".js", ".mjs", ".cjs", ".json", "..."],
    })
    : undefined;
  const asyncCallback = resolveImport && this.async?.();
  if (!resolveImport || !asyncCallback) {
    this.callback?.(null, marked.finish()?.code ?? source);
    return undefined;
  }

  // What this reads is no dependency of the module: saving a component must not rebuild every file that uses it.
  componentTracer.trace(marked.imported, moduleId, projectModulesOnDisk({
    resolve: (specifier, importer) => resolveImport(nodePath.dirname(importer), specifier),
    isProjectSource,
    sourcePath,
  })).then((componentIds) => {
    asyncCallback(null, marked.finish(componentIds)?.code ?? source);
  }).catch((error: unknown) => {
    asyncCallback(error instanceof Error ? error : new Error(String(error)));
  });
  return undefined;
}

module.exports = nudgeUiLoader;
