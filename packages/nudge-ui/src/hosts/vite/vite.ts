import { createReservedRoutes } from "../../project/routes.ts";
import { createSourceRevision, watchSourceRevision } from "../../project/sourceRevision.ts";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import {
  basename,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import type {
  ModuleNode,
  Plugin,
  ResolvedConfig,
  ViteDevServer,
} from "vite";
import {
  createTokenInventory,
  type ArtifactStage,
  type InventoryDiagnostic,
} from "../../css/token-inventory/index.ts";
import {
  RESOLVED_COMPONENT_SHEET_ID,
  VIRTUAL_COMPONENT_SHEET_ID,
  collectSheetStyleImports,
  componentSheetModuleTarget,
  createComponentSheetDocument,
  isComponentSheetRequest,
  serializeComponentSheetEntry,
} from "./componentSheet.ts";
import { findSheetWrapperFile, isSheetWrapperFile } from "../componentFramework/sheet.ts";
import {
  NUDGE_UI_CLIENT_PATH,
  NUDGE_UI_MANIFEST_PATH,
} from "../../transport/index.ts";
import { discoverCssImportGraph, stripCssQuery } from "./tokens/activeStylesheets.ts";
import {
  catalogSourcePath,
  createViteStylesheetArtifact,
  isHostApplicationSource,
  isPackageStylesheet,
  orderViteStylesheetGraph,
} from "./tokens/viteStylesheetArtifacts.ts";
import type { ViteSourceScopeOptions } from "./tokens/viteStylesheetArtifacts.ts";
import type { TokenCatalogDiagnostic } from "./virtual/design-tokens.ts";
import {
  detectStylesheetDialects,
  dialectsInUse,
  interpretDialects,
  observedDialects,
  stylingSystemLabel,
  type DialectInterpretation,
  type DialectName,
  type TailwindV3Config,
  type ThemeContract,
} from "../../css/dialects/index.ts";
import type { ComponentContract } from "../../compiler/index.ts";
import {
  createNudgeUiClientManifest,
  type NudgeUiClientManifest,
  type NudgeUiRuntimeConfig,
} from "../../inspector/clientManifest.ts";
import type { FrameworkHost, FrameworkSupport, ReactOptions } from "./framework.ts";
import { automationManifestFields, isNudgeUiEnabled } from "../environment.ts";
import { createSiteTracker } from "../../compiler/siteMoves.ts";
import { DOCUMENT_HEAD_SCRIPT } from "../../inspector/canvas/documentHeadScript.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface VanillaExtractOptions {
  themeContract?: ThemeContract;
  themeContractModule?: string;
  themeContractExport?: string;
  themeContractPrefix?: string;
  cssValues?: Readonly<Record<string, string>>;
  source?: string;
}

export interface NudgeUiOptions extends ReactOptions {
  enabled?: boolean;
  debug?: boolean;
  demo?: boolean;
  demoPages?: readonly string[];
  demoCardLabels?: readonly string[];
  features?: NudgeUiRuntimeConfig["features"];
  projectId?: string;
  tailwindV3?: { config: TailwindV3Config; source?: string };
  vanillaExtract?: VanillaExtractOptions;
  componentSheet?: { styles?: string[]; wrapper?: string } | false;
  sourceRoots?: readonly string[];
}

const VIRTUAL_TOKENS_ID = "virtual:design-tokens";
const RESOLVED_TOKENS_ID = "\0" + VIRTUAL_TOKENS_ID;
const VIRTUAL_INSPECTOR_ID = "virtual:nudge-ui-inspector";
const RESOLVED_INSPECTOR_ID = "\0" + VIRTUAL_INSPECTOR_ID;
const CSS_EXT = /\.css(?:$|[?#])/;
const CLIENT_PATH = NUDGE_UI_CLIENT_PATH;
const MANIFEST_PATH = NUDGE_UI_MANIFEST_PATH;

const MOUNT_DIV = `<div id="nudge-ui-root"></div>`;
const DEBUG_MOUNT_DIV = `<div id="nudge-ui-root" data-nudge-ui-debug="true"></div>`;
const INSPECTOR_SCRIPT = `<script type="module" src="${CLIENT_PATH}" data-nudge-ui-client data-nudge-ui-manifest="${MANIFEST_PATH}"></script>`;
const LEGACY_INSPECTOR_SCRIPT = `<script type="module" src="/@id/__x00__virtual:nudge-ui-inspector"></script>`;

export function extractViteModuleCss(code: string): string | null {
  const match = /(?:^|;)\s*(?:const|let|var)\s+__vite__css\s*=\s*("(?:[^"\\]|\\.)*")/m.exec(code);
  if (!match) return null;
  try {
    // SAFETY: match[1] is the quoted string literal captured by the regex above, and JSON.parse is wrapped in try/catch.
    const value = JSON.parse(match[1]!) as unknown;
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}


function scanCssFiles(
  rootDir: string,
  files: string[] = [],
  dir = rootDir,
  ignoredDirectory?: string,
): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return files;
  }
  for (const entry of entries) {
    if (
      entry === "node_modules"
      || entry === ".git"
      || entry === "build"
      || entry.startsWith("dist")
    ) continue;
    const full = join(dir, entry);
    try {
      const st = statSync(full);
      if (st.isDirectory()) {
        if (ignoredDirectory && resolve(full) === ignoredDirectory) continue;
        scanCssFiles(rootDir, files, full, ignoredDirectory);
      }
      else if (CSS_EXT.test(entry)) files.push(full);
    } catch {
    }
  }
  return files;
}

export interface TransformIndexHtmlOptions {
  debug?: boolean;
  demoBuild?: boolean;
  demo?: boolean;
  headScript?: string;
}

const SITE_MOVES_ID = "nudge-ui:site-moves";
const RESOLVED_SITE_MOVES_ID = `\0${SITE_MOVES_ID}`;
const SITE_MOVES_EVENT = "nudge-ui:moved";

export function transformIndexHtmlHtml(
  html: string,
  command: "serve" | "build",
  { debug = false, demoBuild = false, demo = false, headScript }: TransformIndexHtmlOptions = {},
): string | null {
  if (command === "build" && !demoBuild) return null;
  if (html.includes("data-nudge-ui-client")) return null;
  const script = demo || demoBuild ? LEGACY_INSPECTOR_SCRIPT : INSPECTOR_SCRIPT;
  const inject = `\n${debug ? DEBUG_MOUNT_DIV : MOUNT_DIV}\n${script}\n`;
  const withFramework = headScript ? prependToHead(html, `<script data-nudge-ui-head>${headScript}</script>`) : html;
  // First of all, so animation libraries read the clock the Inspection tool can slow.
  const withHead = prependToHead(withFramework, `<script data-nudge-ui-clock>${DOCUMENT_HEAD_SCRIPT}</script>`);
  if (withHead.includes("</body>")) {
    return withHead.replace("</body>", `${inject}</body>`);
  }
  return withHead + inject;
}

/** Classic inline scripts run in document order, ahead of every module script. */
function prependToHead(html: string, tag: string): string {
  const head = /<head(?:\s[^>]*)?>/i.exec(html);
  if (!head) return `${tag}\n${html}`;
  const at = head.index + head[0].length;
  return `${html.slice(0, at)}\n${tag}${html.slice(at)}`;
}

function invalidateHmrModules(
  server: ViteDevServer,
  modules: readonly ModuleNode[],
  timestamp: number,
): void {
  const invalidated = new Set<ModuleNode>();
  for (const module of modules) {
    server.moduleGraph.invalidateModule(module, invalidated, timestamp, true);
  }
}

export function createVitePlugins(
  options: NudgeUiOptions = {},
  createFramework: ((options: NudgeUiOptions, host: FrameworkHost) => FrameworkSupport) | null = null,
): Plugin[] {
  const enabled = isNudgeUiEnabled(options.enabled);
  let root: string | undefined;
  let buildOutputDirectory: string | undefined;
  let base = "/";
  let command: "serve" | "build" = "serve";
  let demoBuild = false;
  let watchBuild = false;
  let devServer: ViteDevServer | undefined;
  let postTransformPromise: Promise<void> | null = null;
  const inventory = createTokenInventory();
  const activeHostCssFiles = new Set<string>();
  const stylesheetOrdering = new Map<string, { order?: number; discoveryOrder?: number }>();
  const authoredStylesheetDialects = new Map<string, readonly DialectName[]>();
  const discoveredHostCssFiles = new Set<string>();
  let activePackageCssFiles = new Set<string>();
  let publishedThemeContract: ThemeContract | null = null;
  let publishedThemeContractModuleId: string | null = null;
  let publishedThemeContractLoaded = false;
  let contractDiagnostics: TokenCatalogDiagnostic[] = [];
  let activeGraphDiagnostics: InventoryDiagnostic[] = [];
  const sourceScanDiagnostics = new Map<string, InventoryDiagnostic>();
  let lastPublishedGeneration: string | null = null;

  function sourceScope(): ViteSourceScopeOptions {
    return {
      ...(options.sourceRoots ? { sourceRoots: options.sourceRoots } : {}),
      ...(buildOutputDirectory ? { generatedRoots: [buildOutputDirectory] } : {}),
    };
  }

  function isHostSource(id: string): boolean {
    return isHostApplicationSource(id, root, sourceScope());
  }

  function isPackageSource(id: string): boolean {
    return isPackageStylesheet(id, root, sourceScope());
  }

  function catalogPath(id: string): string {
    return catalogSourcePath(id, root, sourceScope());
  }

  const frameworkModuleId = (id: string): boolean =>
    framework !== null && (id === framework.virtualModuleId || id === resolvedFrameworkModule());
  const resolvedFrameworkModule = (): string | null =>
    framework === null ? null : `\0${framework.virtualModuleId}`;

  const framework = createFramework?.(options, {
    root: () => root,
    isHostSource,
    catalogPath,
  }) ?? null;

  function createStylesheetArtifact(
    input: Parameters<typeof createViteStylesheetArtifact>[0],
  ): ReturnType<typeof createViteStylesheetArtifact> {
    return createViteStylesheetArtifact({ ...input, ...sourceScope() });
  }

  function isGeneratedBuildOutput(id: string): boolean {
    if (!root || id.startsWith("\0")) return false;
    const fileId = id.split(/[?#]/, 1)[0] ?? id;
    const absoluteFile = resolve(fileId);
    if (buildOutputDirectory && (
      absoluteFile === buildOutputDirectory
      || absoluteFile.startsWith(`${buildOutputDirectory}${sep}`)
    )) return true;
    const relativeFile = relative(root, absoluteFile);
    return relativeFile === "build" || relativeFile.startsWith(`build${sep}`);
  }

  function feedCssArtifact(
    id: string,
    rawCode: string,
    stage: ArtifactStage,
    ordering: { order?: number; discoveryOrder?: number } = {},
  ): void {
    if (!CSS_EXT.test(id)) return;
    let code = rawCode;
    const fileId = id.split(/[?#]/, 1)[0] ?? id;
    if (!CSS_EXT.test(fileId)) {
      const unwrapped = extractViteModuleCss(code);
      if (unwrapped !== null) code = unwrapped;
    }
    if (isGeneratedBuildOutput(fileId)) return;
    if (ordering.order !== undefined || ordering.discoveryOrder !== undefined) {
      stylesheetOrdering.set(fileId, { ...ordering });
    }
    if (stage === "authored") {
      const dialects = detectStylesheetDialects(code);
      if (dialects.length > 0) authoredStylesheetDialects.set(fileId, dialects);
      else authoredStylesheetDialects.delete(fileId);
    }
    const artifact = createStylesheetArtifact({
      id: fileId,
      projectRoot: root,
      stage,
      ...(stylesheetOrdering.get(fileId) ?? ordering),
      content: code,
      tailwindV4: authoredStylesheetDialects.get(fileId)?.includes("tailwind-v4") === true,
    });
    inventory.apply(artifact);
    sourceScanDiagnostics.delete(artifact.id);
  }

  function feedCssRemoval(id: string): void {
    const fileId = id.split(/[?#]/, 1)[0] ?? id;
    authoredStylesheetDialects.delete(fileId);
    stylesheetOrdering.delete(fileId);
    discoveredHostCssFiles.delete(fileId);
    const artifact = createStylesheetArtifact({
      id: fileId,
      projectRoot: root,
      stage: "authored",
    });
    sourceScanDiagnostics.delete(artifact.id);
    inventory.apply(artifact);
  }

  function feedCssTransformFailure(id: string): void {
    if (!CSS_EXT.test(id)) return;
    const fileId = id.split(/[?#]/, 1)[0] ?? id;
    if (isGeneratedBuildOutput(fileId)) return;
    inventory.apply(createStylesheetArtifact({
      id: fileId,
      projectRoot: root,
      stage: "transformed",
      failed: true,
    }));
  }
  async function refreshPublishedThemeContract(): Promise<void> {
    const moduleSpecifier = options.vanillaExtract?.themeContractModule;
    if (!moduleSpecifier || !devServer) return;
    const exportName = options.vanillaExtract?.themeContractExport ?? "vars";
    publishedThemeContract = null;
    publishedThemeContractModuleId = null;
    contractDiagnostics = [];

    let resolvedId: string | null = null;
    try {
      resolvedId = (await devServer.pluginContainer.resolveId(moduleSpecifier))?.id ?? null;
    } catch {
    }
    if (!resolvedId) {
      contractDiagnostics = [{
        code: "vanilla-extract-contract-unresolved",
        module: moduleSpecifier,
        message: `Could not resolve vanilla-extract contract module ${moduleSpecifier}.`,
      }];
      publishedThemeContractLoaded = true;
      return;
    }
    publishedThemeContractModuleId = stripCssQuery(resolvedId);

    let namespace: Awaited<ReturnType<ViteDevServer["ssrLoadModule"]>>;
    try {
      namespace = await devServer.ssrLoadModule(resolvedId);
    } catch {
      contractDiagnostics = [{
        code: "vanilla-extract-contract-unresolved",
        module: moduleSpecifier,
        message: `Could not load vanilla-extract contract module ${moduleSpecifier}.`,
      }];
      publishedThemeContractLoaded = true;
      return;
    }
    const exported = namespace[exportName];
    if (exported === undefined) {
      contractDiagnostics = [{
        code: "vanilla-extract-contract-missing-export",
        module: moduleSpecifier,
        exportName,
        message: `Vanilla-extract contract module ${moduleSpecifier} does not export ${exportName}.`,
      }];
    } else if (!isRecord(exported)) {
      contractDiagnostics = [{
        code: "vanilla-extract-contract-unsupported-shape",
        module: moduleSpecifier,
        exportName,
        message: `Vanilla-extract contract export ${exportName} from ${moduleSpecifier} must be an object.`,
      }];
    } else {
      publishedThemeContract = exported;
    }
    publishedThemeContractLoaded = true;
  }

  async function ensurePublishedThemeContract(): Promise<void> {
    if (!options.vanillaExtract?.themeContractModule || publishedThemeContractLoaded) return;
    await refreshPublishedThemeContract();
  }


  function syncInventoryContributions(): DialectInterpretation {
    const detected = new Set([...authoredStylesheetDialects.values()].flat());
    const interpretation = interpretDialects({
      ...(options.tailwindV3 === undefined ? {} : { tailwindV3: options.tailwindV3 }),
      tailwindV3Css: detected.has("tailwind-v3"),
      tailwindV4Css: detected.has("tailwind-v4"),
      ...(options.vanillaExtract?.themeContract === undefined ? {} : {
        inlineThemeContract: {
          contract: options.vanillaExtract.themeContract,
          ...(options.vanillaExtract.cssValues === undefined
            ? {}
            : { cssValues: options.vanillaExtract.cssValues }),
          ...(options.vanillaExtract.source === undefined
            ? {}
            : { source: options.vanillaExtract.source }),
        },
      }),
      publishedThemeContract: {
        attempted: options.vanillaExtract?.themeContractModule !== undefined
          && publishedThemeContractLoaded,
        contract: publishedThemeContract,
        fromPackage: publishedThemeContractModuleId !== null
          && isPackageStylesheet(publishedThemeContractModuleId, root),
        ...(options.vanillaExtract?.themeContractPrefix === undefined
          ? {}
          : { prefix: options.vanillaExtract.themeContractPrefix }),
        source: options.vanillaExtract?.source ?? options.vanillaExtract?.themeContractModule ?? "",
        diagnostics: contractDiagnostics,
      },
      diagnostics: [...sourceScanDiagnostics.values(), ...activeGraphDiagnostics],
    });
    for (const contribution of interpretation.contributions) inventory.applyContribution(contribution);
    return interpretation;
  }

  function invalidateTokensIfChanged(server: ViteDevServer) {
    const generation = currentTokenGeneration();
    if (generation === lastPublishedGeneration) return { changed: false, generation };
    lastPublishedGeneration = generation;
    const virtual = server.moduleGraph.getModuleById(RESOLVED_TOKENS_ID);
    if (virtual) server.moduleGraph.invalidateModule(virtual);
    return virtual ? { changed: true, generation, virtual } : { changed: true, generation };
  }

  function currentTokenGeneration(): string {
    syncInventoryContributions();
    return inventory.snapshot().generation;
  }

  async function handleStylesheetWatchEvent(
    server: ViteDevServer,
    file: string,
    event: "add" | "unlink",
  ): Promise<void> {
    if (!enabled || command !== "serve" || !CSS_EXT.test(file)) return;
    const previousGeneration = currentTokenGeneration();
    postTransformPromise = null;

    if (event === "unlink") {
      server.moduleGraph.onFileDelete(file);
      activeHostCssFiles.delete(stripCssQuery(file));
      feedCssRemoval(file);
    } else {
      if (isHostSource(file)) {
        try {
          feedCssArtifact(file, readFileSync(file, "utf8"), "authored");
        } catch {
          const source = catalogPath(file);
          sourceScanDiagnostics.set(source, {
            code: "stylesheet-unreadable",
            artifact: source,
            message: `Could not read stylesheet ${source}.`,
          });
        }
      }
    }

    await refreshActiveStylesheetTokens();
    if (event === "add" && activeHostCssFiles.has(stripCssQuery(file))) {
      try {
        await server.transformRequest(file);
      } catch {
        if (existsSync(file)) feedCssTransformFailure(file);
      }
    }

    const { generation } = invalidateTokensIfChanged(server);
    if (generation !== previousGeneration) {
      server.ws.send({ type: "full-reload", path: "*" });
    }
  }

  async function refreshActiveStylesheetTokens(): Promise<void> {
    if (!devServer || !root) return;
    const graphModules = devServer.moduleGraph?.idToModuleMap;
    if (graphModules) {
      activeHostCssFiles.clear();
      for (const module of graphModules.values()) {
        const id = module.id && stripCssQuery(module.id);
        if (id && CSS_EXT.test(id) && isHostSource(id)
          && module.importers.size > 0) activeHostCssFiles.add(id);
      }
    }
    const graph = await discoverCssImportGraph([...activeHostCssFiles], {
      read: (id) => readFileSync(id, "utf8"),
      resolve: async (specifier, importer) => {
        const resolved = await devServer!.pluginContainer.resolveId(specifier, importer);
        if (resolved?.id) return resolved.id;
        try {
          return createRequire(importer).resolve(specifier);
        } catch {
          return null;
        }
      },
    });
    const nextPackageFiles = new Set<string>();
    for (const { id, code, ...ordering } of orderViteStylesheetGraph(
      graph,
      activeHostCssFiles.size,
    )) {
      const fileId = stripCssQuery(id);
      feedCssArtifact(fileId, code, "authored", ordering);
      if (isPackageSource(fileId)) nextPackageFiles.add(fileId);
    }
    for (const previous of activePackageCssFiles) {
      if (!nextPackageFiles.has(previous)) feedCssRemoval(previous);
    }
    activeGraphDiagnostics = [
      ...graph.unreadable.map((id): InventoryDiagnostic => ({
        code: "stylesheet-unreadable",
        artifact: catalogPath(id),
        message: `Could not read stylesheet ${catalogPath(id)}.`,
      })),
      ...graph.unresolved.map(({ importer, specifier }): InventoryDiagnostic => ({
        code: "stylesheet-unresolved",
        artifact: catalogPath(importer),
        module: specifier,
        message: `Could not resolve stylesheet import ${specifier} from ${catalogPath(importer)}.`,
      })),
    ];
    activePackageCssFiles = nextPackageFiles;
  }

  function ensurePostTransformCss(): Promise<void> {
    if (!devServer || !root || command !== "serve") return Promise.resolve();
    if (postTransformPromise) return postTransformPromise;

    postTransformPromise = (async () => {
      await refreshActiveStylesheetTokens();
      const cssPaths = activeHostCssFiles.size > 0
        ? activeHostCssFiles
        : discoveredHostCssFiles;
      await Promise.all([...cssPaths].map(async (cssPath) => {
        try {
          await devServer!.transformRequest(cssPath);
        } catch {
          if (existsSync(cssPath)) feedCssTransformFailure(cssPath);
        }
      }));
    })();
    return postTransformPromise;
  }

  async function ensureTokenInputs(): Promise<void> {
    await Promise.all([ensurePostTransformCss(), ensurePublishedThemeContract()]);
  }

  async function buildClientManifest(): Promise<NudgeUiClientManifest> {
    await ensureTokenInputs();
    return createNudgeUiClientManifest({
      runtime: buildRuntimeSnapshot(),
      ...automationManifestFields(),
    });
  }

  function buildRuntimeSnapshot(): NudgeUiRuntimeConfig {
    const interpretation = syncInventoryContributions();
    const snapshot = inventory.snapshot();
    const stylingDialects = dialectsInUse(snapshot.tokens, observedDialects(interpretation));
    const tokenDiagnostics: TokenCatalogDiagnostic[] = snapshot.diagnostics.map((diagnostic) => ({
      code: diagnostic.code,
      message: diagnostic.message,
      module: diagnostic.module ?? diagnostic.artifact ?? "token-inventory",
      ...(diagnostic.exportName !== undefined ? { exportName: diagnostic.exportName } : {}),
    }));
    return {
      projectId: options.projectId ?? (root ? basename(root) : "vite"),
      host: framework?.hostLabel ?? "static-html",
      framework: framework?.framework ?? "HTML",
      stylingSystem: stylingSystemLabel(stylingDialects),
      stylingDialects,
      ...(options.demo === true ? { demo: true } : {}),
      ...(options.demoPages === undefined ? {} : { demoPages: options.demoPages }),
      ...(options.demoCardLabels === undefined ? {} : { demoCardLabels: options.demoCardLabels }),
      ...(options.features === undefined ? {} : { features: options.features }),
      capabilities: { componentSemantics: framework !== null },
      tokenCatalog: snapshot.definitions.map((definition) => ({
        ...definition,
        declarations: definition.declarations.map((declaration) => ({ ...declaration })),
      })),
      tokens: snapshot.tokens,
      tokenDiagnostics,
      tokenGeneration: snapshot.generation,
      componentContracts: componentContractCatalog(),
      ...(componentSheetEnabled() ? { componentSheet: true } : {}),
    };
  }

  function componentSheetEnabled(): boolean {
    return framework !== null
      && framework.adapter.runtimeModules.sheet !== null
      && command === "serve"
      && options.componentSheet !== false;
  }

  async function discoverSheetStyles(): Promise<string[]> {
    if (!root || !devServer) return [];
    const override = options.componentSheet;
    if (override && override.styles && override.styles.length > 0) return override.styles;
    const htmlFile = join(root, "index.html");
    let source: string;
    try {
      source = readFileSync(htmlFile, "utf8");
    } catch {
      return [];
    }
    const server = devServer;
    const files = await collectSheetStyleImports({ file: htmlFile, source }, {
      read(file) {
        try {
          return readFileSync(file, "utf8");
        } catch {
          return null;
        }
      },
      async resolve(specifier, importer) {
        if (/^(?:https?:)?\/\//.test(specifier) || specifier.startsWith("data:")) return null;
        return (await server.pluginContainer.resolveId(specifier, importer))?.id ?? null;
      },
      isProjectSource: (file) => isHostSource(file),
    });
    return files.map((file) => `/@fs/${file.replace(/^\//, "")}`);
  }

  function sheetWrapperFile(): string | null {
    if (!root || !framework) return null;
    const configured = options.componentSheet ? options.componentSheet.wrapper : undefined;
    return findSheetWrapperFile(framework.adapter, root, configured, (file) => existsSync(file) && statSync(file).isFile());
  }

  async function serializeComponentSheet(componentId: string | null): Promise<string> {
    const catalog = componentContractCatalog();
    const contracts = componentId === null ? catalog : catalog.filter((contract) => contract.componentId === componentId);
    const wrapper = sheetWrapperFile();
    return serializeComponentSheetEntry({
      ...(framework ? { framework: framework.adapter } : {}),
      contracts,
      wrapper,
      ...(root && wrapper ? { wrapperPath: relative(root, wrapper) } : {}),
      styles: await discoverSheetStyles(),
      projectFile(contract) {
        if (!root) return null;
        const file = resolve(root, contract.file);
        return existsSync(file) && statSync(file).isFile() ? file : null;
      },
    });
  }

  function sheetModules(server: ViteDevServer): ModuleNode[] {
    return [...server.moduleGraph.idToModuleMap.entries()]
      .filter(([id]) => componentSheetModuleTarget(id) !== undefined)
      .map(([, module]) => module);
  }

  async function refreshAfterAsyncContracts(server: ViteDevServer): Promise<void> {
    try {
      const components = framework
        ? server.moduleGraph.getModuleById(resolvedFrameworkModule()!)
        : undefined;
      const modules = [components, ...sheetModules(server)].filter((module): module is ModuleNode => module !== undefined);
      for (const module of modules) server.moduleGraph.invalidateModule(module);
      if (!components || typeof server.reloadModule !== "function") {
        server.ws.send({ type: "full-reload", path: "*" });
        return;
      }
      await Promise.all(modules.map((module) => server.reloadModule(module)));
    } catch (error) {
      server.config.logger.warn(`[nudge-ui] Could not refresh type-aware component contracts: ${String(error)}`);
    }
  }

  function componentContractCatalog(): ComponentContract[] {
    return framework?.contracts() ?? [];
  }

  const sites = createSiteTracker();
  /** Tells open pages where each element went when its file changed, so pending edits stay on their element. */
  function reportSiteMoves(server: ViteDevServer, file: string, code: string): void {
    const path = catalogPath(file);
    const moves = [...sites.update(file, code)].map(([from, to]) => [`${path}:${from}`, `${path}:${to}`]);
    if (moves.length > 0) server.ws.send({ type: "custom", event: SITE_MOVES_EVENT, data: moves });
  }

  const plugin: Plugin = {
    name: "nudge-ui",
    enforce: "pre",
    config(userConfig, env) {
      if (!enabled || env.command !== "serve") return;
      const frameworkConfig = framework?.viteConfig({
        projectRoot: userConfig.root ?? process.cwd(),
        demo: options.demo === true,
        existingDedupe: userConfig.resolve?.dedupe ?? [],
      });
      const ignored = userConfig.server?.watch?.ignored;
      return {
        ...frameworkConfig,
        server: {
          watch: {
            ignored: [
              ...(ignored === undefined ? [] : Array.isArray(ignored) ? ignored : [ignored]),
              "**/.nudge",
              "**/.nudge/**",
            ],
          },
        },
      };
    },
    configResolved(config: ResolvedConfig) {
      root = config.root;
      command = config.command;
      base = config.base ?? "/";
      demoBuild = options.demo === true && config.mode === "nudge-demo";
      watchBuild = Boolean(config.build?.watch);
      buildOutputDirectory = config.build?.outDir
        ? resolve(config.root, config.build.outDir)
        : undefined;
    },
    configureServer(server) {
      if (!enabled || command !== "serve") return;
      devServer = server;
      const runtimeWarning = framework?.unresolvedRuntimeWarning();
      if (runtimeWarning) server.config.logger.warn(runtimeWarning);
      framework?.onContractsChanged(() => void refreshAfterAsyncContracts(server));
      const refreshSheets = (file: string): void => {
        if (root && framework && isSheetWrapperFile(framework.adapter, file, root)) void refreshAfterAsyncContracts(server);
      };
      server.watcher?.on("add", refreshSheets);
      server.watcher?.on("unlink", refreshSheets);
      server.httpServer?.once("close", () => framework?.dispose());
      const sourceRevision = createSourceRevision(() => root);
      watchSourceRevision(server.watcher, sourceRevision);
      const reservedRoutes = createReservedRoutes({
        root: () => root ?? process.cwd(),
        manifest: buildClientManifest,
        transformHtml: (url, html) => server.transformIndexHtml(url, html),
        library: componentSheetEnabled,
        sourceRevision: () => sourceRevision.value(),
      });
      server.middlewares?.use(async (request, response, next) => {
        try {
          if (await reservedRoutes(request, response)) return;
        } catch (error) {
          next(error);
          return;
        }
        const pathname = new URL(request.url ?? "/", "http://nudge-ui.local").pathname;
        if (
          componentSheetEnabled()
          && isComponentSheetRequest(pathname)
          && (request.method === "GET" || request.method === "HEAD")
        ) {
          response.statusCode = 200;
          response.setHeader("Content-Type", "text/html; charset=utf-8");
          response.setHeader("Cache-Control", "no-store");
          response.end(request.method === "HEAD" ? undefined : await server.transformIndexHtml(
            request.url ?? pathname,
            createComponentSheetDocument(new URL(request.url ?? pathname, "http://nudge.local").searchParams.get("component")),
          ));
          return;
        }
        next();
      });
      server.watcher?.on("add", (file) => handleStylesheetWatchEvent(server, file, "add"));
      server.watcher?.on("unlink", (file) => handleStylesheetWatchEvent(server, file, "unlink"));
    },
    buildStart() {
      // The browser may load virtual:design-tokens before styles.css transforms, so collect CSS up front.
      if (!enabled || (command !== "serve" && !demoBuild) || !root) return;
      for (const cssPath of scanCssFiles(root, [], root, buildOutputDirectory)) {
        try {
          const code = readFileSync(cssPath, "utf8");
          if (isHostSource(cssPath)) discoveredHostCssFiles.add(cssPath);
          feedCssArtifact(cssPath, code, "authored");
        } catch {
          const rel = catalogPath(cssPath);
          sourceScanDiagnostics.set(rel, {
            code: "stylesheet-unreadable",
            artifact: rel,
            message: `Could not read stylesheet ${rel}.`,
          });
        }
      }
      framework?.warmUp();
    },
    closeBundle() {
      if (command === "build" && !watchBuild) framework?.dispose();
    },
    resolveId(id) {
      if (id === SITE_MOVES_ID) return RESOLVED_SITE_MOVES_ID;
      if (id === VIRTUAL_TOKENS_ID || id === RESOLVED_TOKENS_ID) return RESOLVED_TOKENS_ID;
      if (id === VIRTUAL_INSPECTOR_ID || id === RESOLVED_INSPECTOR_ID) return RESOLVED_INSPECTOR_ID;
      if (componentSheetEnabled() && componentSheetModuleTarget(id) !== undefined) {
        const component = componentSheetModuleTarget(id);
        return component ? `${RESOLVED_COMPONENT_SHEET_ID}?component=${encodeURIComponent(component)}` : RESOLVED_COMPONENT_SHEET_ID;
      }
      if (frameworkModuleId(id)) return resolvedFrameworkModule();
      return null;
    },
    async load(id) {
      if (id === RESOLVED_TOKENS_ID) {
        // Production builds receive an empty token table.
        if (command === "build" && !demoBuild) {
          return `export const tokenCatalog = [];\nexport const tokens = [];\nexport const tokenDiagnostics = [];\nexport const tokenGeneration = "";\nexport const nudgeUiProjectId = "";\nexport default tokens;\n`;
        }
        await ensureTokenInputs();
        const runtime = buildRuntimeSnapshot();
        lastPublishedGeneration = runtime.tokenGeneration;
        return `export const tokenCatalog = ${JSON.stringify(runtime.tokenCatalog)};\nexport const tokens = ${JSON.stringify(runtime.tokens)};\nexport const tokenDiagnostics = ${JSON.stringify(runtime.tokenDiagnostics)};\nexport const tokenGeneration = ${JSON.stringify(runtime.tokenGeneration)};\nexport const nudgeUiProjectId = ${JSON.stringify(runtime.projectId)};\nexport default tokens;\n`;
      }
      if (id === RESOLVED_SITE_MOVES_ID) {
        return `import.meta.hot?.on("${SITE_MOVES_EVENT}", (detail) => window.dispatchEvent(new CustomEvent("${SITE_MOVES_EVENT}", { detail })));`;
      }
      if (id === RESOLVED_INSPECTOR_ID) {
        if (command === "build" && !demoBuild) {
          return `export {};\n`;
        }
        if (options.demo === true) {
          const identity = buildRuntimeSnapshot();
          return [
            'import { bootstrapNudgeUi, configureNudgeUiRuntime, detectFramework, isCanvasRenderer, isNudgeUiDirectUrl, openDemoEditor, readNudgeUiEditorTarget } from "nudge-ui/internal/inspector";',
            'import { tokenCatalog, tokens, tokenDiagnostics, tokenGeneration, nudgeUiProjectId } from "virtual:design-tokens";',
            ...(framework
              ? [`import { componentContracts } from ${JSON.stringify(framework.virtualModuleId)};`]
              : []),
            'const __nudge_ui_renderer = isCanvasRenderer();',
            'const __nudge_ui_editor_target = __nudge_ui_renderer || isNudgeUiDirectUrl(window.location.href) ? null : readNudgeUiEditorTarget(window.location.href);',
            'if (__nudge_ui_editor_target) document.documentElement.setAttribute("data-nudge-ui-editor", "");',
            'if (__nudge_ui_renderer) document.documentElement.setAttribute("data-nudge-ui-renderer", "");',
            'if (__nudge_ui_editor_target || __nudge_ui_renderer) {',
            '  configureNudgeUiRuntime({',
            '    projectId: nudgeUiProjectId,',
            `    host: ${JSON.stringify(identity.host)},`,
            `    framework: ${JSON.stringify(identity.framework)},`,
            '    stylingSystem: detectFramework(tokens).stylingSystem,',
            '    stylingDialects: detectFramework(tokens).stylingDialects,',
            '    demo: true,',
            `    demoPages: ${JSON.stringify(options.demoPages ?? [])},`,
            `    demoCardLabels: ${JSON.stringify(options.demoCardLabels ?? [])},`,
            `    features: ${JSON.stringify(options.features ?? {})},`,
            `    capabilities: { componentSemantics: ${String(framework !== null)} },`,
            '    tokenCatalog,',
            '    tokens,',
            '    tokenDiagnostics,',
            '    tokenGeneration,',
            `    componentContracts${framework ? "" : ": []"},`,
            '  });',
            '  const __dt_root = document.getElementById("nudge-ui-root");',
            '  if (__dt_root) {',
            '    bootstrapNudgeUi(__dt_root);',
            '  }',
            '}',
            'window.addEventListener("nudge-ui:open", () => openDemoEditor());',
          ].join("\n");
        }
        return null;
      }
      if (id.startsWith(RESOLVED_COMPONENT_SHEET_ID) && componentSheetEnabled()) {
        return serializeComponentSheet(componentSheetModuleTarget(id) ?? null);
      }
      if (framework && id === resolvedFrameworkModule()) {
        const productionBuild = command === "build" && !demoBuild;
        return framework.serializeVirtualModule(productionBuild ? [] : framework.contracts());
      }
      return null;
    },
    // React's Vite plugin is also `enforce: "pre"` with no explicit hook order, so hook-level `order: "pre"` is what parses authored TSX before Babel shifts the AST locations data-src depends on.
    transform: {
      order: "pre",
      async handler(code, id) {
        if (!enabled) return null;
        if (command === "build" && !demoBuild) return null;
        if (CSS_EXT.test(id)) {
          const fileId = stripCssQuery(id);
          if (isHostSource(fileId)) {
            activeHostCssFiles.add(fileId);
            discoveredHostCssFiles.add(fileId);
          }
          feedCssArtifact(id, code, "authored");
          return null;
        }
        if (!framework) return null;
        if (command === "serve" && framework.owns(id) && isHostSource(id)) sites.seed(id, code);
        return framework.transform({
          resolve: async (specifier, importer) => {
            const resolved = await this.resolve(specifier, importer, { skipSelf: true });
            return resolved ? stripCssQuery(resolved.id) : null;
          },
          warn: (message) => this.warn(message),
        }, code, id);
      },
    },
    transformIndexHtml(html) {
      // The static demo build imports the virtual module from the app entry; Vite cannot preserve the dev HTML URL.
      if (!enabled || demoBuild) return;
      const headScript = framework?.documentHeadScript;
      const out = transformIndexHtmlHtml(html, command, {
        debug: options.debug === true,
        demoBuild,
        demo: options.demo === true,
        ...(headScript ? { headScript } : {}),
      });
      if (command !== "serve" || !framework) return out ?? undefined;
      // The editor's own document already carries the client, but it still has to hear about moved code.
      const page = out ?? html;
      const listener = `<script type="module" src="${base}@id/__x00__${SITE_MOVES_ID}"></script>\n`;
      return page.includes("</body>") ? page.replace("</body>", `${listener}</body>`) : page + listener;
    },
    async handleHotUpdate(ctx) {
      if (!enabled || command !== "serve") return;
      if (publishedThemeContractModuleId && stripCssQuery(ctx.file) === publishedThemeContractModuleId) {
        const previousGeneration = currentTokenGeneration();
        invalidateHmrModules(ctx.server, ctx.modules, ctx.timestamp);
        publishedThemeContractLoaded = false;
        await ensurePublishedThemeContract();
        const { changed, generation, virtual } = invalidateTokensIfChanged(ctx.server);
        if (changed && virtual) return [...ctx.modules, virtual];
        if (generation !== previousGeneration) {
          ctx.server.ws.send({ type: "full-reload", path: "*" });
        }
        return;
      }
      if (framework?.owns(ctx.file)) {
        const previousGeneration = currentTokenGeneration();
        const previousContracts = JSON.stringify(componentContractCatalog());
        try {
          const code = await ctx.read();
          reportSiteMoves(ctx.server, ctx.file, code);
          framework.observe(ctx.file, code);
        } catch {
          framework.forget(ctx.file);
        }
        invalidateHmrModules(ctx.server, ctx.modules, ctx.timestamp);
        try {
          await ctx.server.transformRequest(ctx.file);
        } catch {
        }
        postTransformPromise = null;
        await ensurePostTransformCss();

        const virtualComponents = ctx.server.moduleGraph.getModuleById(resolvedFrameworkModule()!);
        const { changed, generation, virtual: virtualTokens } = invalidateTokensIfChanged(ctx.server);
        const contractsChanged = JSON.stringify(componentContractCatalog()) !== previousContracts;
        const modules = [...ctx.modules];
        if (contractsChanged && virtualComponents) {
          ctx.server.moduleGraph.invalidateModule(virtualComponents);
          modules.push(virtualComponents);
        }
        if (contractsChanged) {
          for (const virtualSheet of sheetModules(ctx.server)) {
            ctx.server.moduleGraph.invalidateModule(virtualSheet);
            modules.push(virtualSheet);
          }
        }
        if (changed && virtualTokens) {
          modules.push(virtualTokens);
        }
        const tokensChanged = generation !== previousGeneration;
        if ((contractsChanged && !virtualComponents) || (tokensChanged && !virtualTokens)) {
          ctx.server.ws.send({ type: "full-reload", path: "*" });
        }
        return modules.length > 0 ? [...new Set(modules)] : undefined;
      }
      if (!CSS_EXT.test(ctx.file)) return;
      const previousGeneration = currentTokenGeneration();

      let hasAuthoredObservation = false;
      try {
        const code = await ctx.read();
        hasAuthoredObservation = true;
        feedCssArtifact(ctx.file, code, "authored");
      } catch {
        const fileId = stripCssQuery(ctx.file);
        if (!existsSync(fileId)) {
          feedCssRemoval(ctx.file);
        } else {
          const rel = catalogPath(fileId);
          sourceScanDiagnostics.set(rel, {
            code: "stylesheet-unreadable",
            artifact: rel,
            message: `Could not read stylesheet ${rel}. Keeping its last valid token inventory entry.`,
          });
        }
      }

      await refreshActiveStylesheetTokens();

      postTransformPromise = null;
      try {
        await ctx.server.transformRequest(ctx.file);
      } catch {
        if (hasAuthoredObservation) feedCssTransformFailure(ctx.file);
      }

      const { changed, generation, virtual } = invalidateTokensIfChanged(ctx.server);
      if (generation !== previousGeneration && !virtual) {
        ctx.server.ws.send({ type: "full-reload", path: "*" });
      }
      const modules: NonNullable<ReturnType<typeof ctx.server.moduleGraph.getModuleById>>[] = [];
      if (changed && virtual) modules.push(virtual);
      for (const m of ctx.modules) {
        if (m) modules.push(m);
      }
      const seen = new Set<string>();
      return modules.filter((m) => {
        if (seen.has(m.id ?? "")) return false;
        seen.add(m.id ?? m.url);
        return true;
      });
    },
  };

  // Tailwind's generator is a pre-transform hook, so this companion stays in Vite's normal group: after every pre plugin regardless of user order, and before Vite's CSS-post wrapper.
  const transformedCssObserver: Plugin = {
    name: "nudge-ui:transformed-css",
    apply: "serve",
    transform(code, id) {
      if (!enabled || command !== "serve" || !CSS_EXT.test(id)) return null;
      feedCssArtifact(id, code, "transformed");
      const virtual = devServer?.moduleGraph.getModuleById(RESOLVED_TOKENS_ID);
      if (virtual) devServer?.moduleGraph.invalidateModule(virtual);
      return null;
    },
  };

  return [plugin, transformedCssObserver];
}
