import { createReloadStream, createReservedRoutes, type ReloadStream } from "../../project/routes.ts";
import { createSourceRevision, watchSourceRevision } from "../../project/sourceRevision.ts";
import { listFiles } from "../../project/listFiles.ts";
import { existsSync, readFileSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import {
  basename,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import type {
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
  REACT_ROUTER_HOT_RELOAD_ID,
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
  NUDGE_UI_RELOAD_PATH,
  NUDGE_UI_ROUTE_PREFIX,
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
import type { ComponentContract, PageScripts } from "../../compiler/index.ts";
import {
  createNudgeUiClientManifest,
  type NudgeUiClientManifest,
  type NudgeUiRuntimeConfig,
} from "../../inspector/clientManifest.ts";
import type { FrameworkHost, FrameworkSupport, ReactOptions } from "./framework.ts";
import { automationManifestFields, isNudgeUiEnabled } from "../environment.ts";
import { fingerprintSource } from "../../compiler/sourceFingerprint.ts";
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

/** What `transformIndexHtml` adds to a page, for an app that draws its own `<html>` in JSX, such as React Router's. */
function createPageScripts(headScript: string | null): PageScripts {
  const inline = (attributes: string, code: string): string =>
    `<script ${attributes} dangerouslySetInnerHTML={{ __html: ${JSON.stringify(code)} }} />`;
  return {
    head: (attributes) => inline(`data-nudge-ui-clock="" ${attributes}`, DOCUMENT_HEAD_SCRIPT)
      + (headScript ? inline(`data-nudge-ui-head="" ${attributes}`, headScript) : ""),
    // `async`, because a page that streams slow data ends only when the last of it is in. And without a `src`,
    // because React moves an async script that has one to the `<head>`, where it can run before there is a body.
    body: (attributes) => inline(
      `type="module" async data-nudge-ui-client="" data-nudge-ui-manifest="${MANIFEST_PATH}" ${attributes}`,
      `import ${JSON.stringify(CLIENT_PATH)};`,
    ),
  };
}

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
  const withFramework = headScript ? prependToHead(html, frameworkHeadTag(headScript)) : html;
  // First of all, so animation libraries read the clock the Inspection tool can slow.
  const withHead = prependToHead(withFramework, `<script data-nudge-ui-clock>${DOCUMENT_HEAD_SCRIPT}</script>`);
  if (withHead.includes("</body>")) {
    return withHead.replace("</body>", `${inject}</body>`);
  }
  return withHead + inject;
}

function frameworkHeadTag(headScript: string): string {
  return `<script data-nudge-ui-head>${headScript}</script>`;
}

/** Classic inline scripts run in document order, ahead of every module script. */
function prependToHead(html: string, tag: string): string {
  const head = /<head(?:\s[^>]*)?>/i.exec(html);
  if (!head) return `${tag}\n${html}`;
  const at = head.index + head[0].length;
  return `${html.slice(0, at)}\n${tag}${html.slice(at)}`;
}

/** Page loads and saves arrive as bursts of compiled files; Nudge does its own work after a burst, never during one. */
const QUIET_MS = 100;

/** What an integration that serves its own manifest, such as Astro, needs from the shared plugin. */
export interface NudgeUiViteApi {
  readonly reload: ReloadStream;
  manifest(describe?: (runtime: NudgeUiRuntimeConfig) => NudgeUiRuntimeConfig): Promise<NudgeUiClientManifest>;
}

interface Knowledge {
  readonly tokenGeneration: string;
  /** The catalog hands out the same list until something in it changes. */
  readonly contracts: readonly ComponentContract[];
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
  /** Files saved since Nudge last looked, with the reader Vite gave for them. */
  const changedStylesheets = new Map<string, () => string | Promise<string>>();
  const changedComponents = new Set<string>();
  let tokenInputs = Promise.resolve();
  let tokenInputsStale = true;
  /** What open editors were last told about; null until something asks. */
  let announced: Knowledge | null = null;
  let loadedTokenGeneration: string | null = null;
  let loadedContracts: readonly ComponentContract[] | null = null;
  const loadedSheets = new Map<string, string>();
  /** Stylesheets as Vite compiled them, parsed once somebody looks. */
  const compiledStylesheets = new Map<string, { id: string; code: string; stage: ArtifactStage }>();
  const compiledFingerprints = new Map<string, string>();
  let stylesheetsChanged = true;
  let stylesheetsFound: Promise<void> | null = null;
  let refreshTimer: NodeJS.Timeout | null = null;
  let refreshing = Promise.resolve();
  // Starts at the clock so an editor that outlives a server restart never sees the count go back.
  let revision = Date.now();
  const reload = createReloadStream(() => revision);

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
  const pageScripts = createPageScripts(framework?.documentHeadScript ?? null);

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

  /** Called while a page waits for this stylesheet, so it only takes note. */
  function noteCompiledStylesheet(id: string, code: string, stage: ArtifactStage): void {
    const key = `${stage}:${stripCssQuery(id)}`;
    compiledStylesheets.set(key, { id, code, stage });
    const fingerprint = fingerprintSource(code);
    if (compiledFingerprints.get(key) === fingerprint) return;
    compiledFingerprints.set(key, fingerprint);
    stylesheetsChanged = true;
    noteChange();
  }

  function readCompiledStylesheets(): void {
    const compiled = [...compiledStylesheets.values()];
    compiledStylesheets.clear();
    for (const { id, code, stage } of compiled) feedCssArtifact(id, code, stage);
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
    readCompiledStylesheets();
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
    readCompiledStylesheets();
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

  function currentTokenGeneration(): string {
    syncInventoryContributions();
    return inventory.snapshot().generation;
  }

  function currentKnowledge(): Knowledge {
    return { tokenGeneration: currentTokenGeneration(), contracts: componentContractCatalog() };
  }

  async function readChangedStylesheets(): Promise<void> {
    const changed = [...changedStylesheets];
    changedStylesheets.clear();
    for (const [file, read] of changed) {
      try {
        feedCssArtifact(file, await read(), "authored");
      } catch {
        if (!existsSync(file)) {
          activeHostCssFiles.delete(file);
          feedCssRemoval(file);
          continue;
        }
        const source = catalogPath(file);
        sourceScanDiagnostics.set(source, {
          code: "stylesheet-unreadable",
          artifact: source,
          message: `Could not read stylesheet ${source}. Keeping its last valid token inventory entry.`,
        });
      }
    }
  }

  async function refreshActiveStylesheetTokens(): Promise<void> {
    if (!devServer || !root) return;
    const graphModules = devServer.moduleGraph?.idToModuleMap;
    const before = [...activeHostCssFiles].join("\n");
    if (graphModules) {
      activeHostCssFiles.clear();
      for (const module of graphModules.values()) {
        const id = module.id && stripCssQuery(module.id);
        if (id && CSS_EXT.test(id) && isHostSource(id)
          && module.importers.size > 0) activeHostCssFiles.add(id);
      }
    }
    if (!stylesheetsChanged && [...activeHostCssFiles].join("\n") === before) return;
    stylesheetsChanged = false;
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

  /** A page can use a stylesheet Vite never compiles, such as one in the public folder, and its tokens count too. */
  async function findStylesheets(): Promise<void> {
    if (!root) return;
    const files = await listFiles(root, {
      accepts: (name) => CSS_EXT.test(name),
      skipsDirectory: (name, path) => name === "node_modules" || name === ".git" || name === "build"
        || name.startsWith("dist") || path === buildOutputDirectory,
    });
    for (const file of files) {
      if (discoveredHostCssFiles.has(file)) continue;
      if (isHostSource(file)) discoveredHostCssFiles.add(file);
      changedStylesheets.set(file, () => readFile(file, "utf8"));
    }
  }

  async function transformStylesheets(files: Iterable<string>): Promise<void> {
    await Promise.all([...files].map(async (file) => {
      try {
        await devServer?.transformRequest(file);
      } catch {
        if (existsSync(file)) feedCssTransformFailure(file);
      }
    }));
  }

  async function readTokenInputs(): Promise<void> {
    // A save can add or drop a stylesheet import, which Vite only learns by compiling the file.
    const components = [...changedComponents];
    changedComponents.clear();
    await Promise.all(components.map((file) => devServer?.transformRequest(file).catch(() => null)));
    await (stylesheetsFound ??= findStylesheets());
    readCompiledStylesheets();
    await readChangedStylesheets();
    if (command === "serve") {
      await refreshActiveStylesheetTokens();
      await transformStylesheets(activeHostCssFiles);
    }
    await ensurePublishedThemeContract();
  }

  function ensureTokenInputs(): Promise<void> {
    if (tokenInputsStale) {
      tokenInputsStale = false;
      tokenInputs = tokenInputs.then(readTokenInputs, readTokenInputs);
    }
    return tokenInputs;
  }

  async function buildClientManifest(
    describe: (runtime: NudgeUiRuntimeConfig) => NudgeUiRuntimeConfig = (runtime) => runtime,
  ): Promise<NudgeUiClientManifest> {
    await ensureTokenInputs();
    announced ??= currentKnowledge();
    return createNudgeUiClientManifest({
      runtime: describe(buildRuntimeSnapshot()),
      revision,
      reload: { endpoint: NUDGE_UI_RELOAD_PATH, strategy: "refresh-manifest" },
      ...automationManifestFields(),
    });
  }

  function scheduleRefresh(): void {
    if (!devServer) return;
    const server = devServer;
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      refreshing = refreshing.then(() => refresh(server)).catch((error) => {
        server.config.logger.warn(`[nudge-ui] Could not refresh the editor: ${String(error)}`);
      });
    }, QUIET_MS);
    refreshTimer.unref();
  }

  /** Brings open editors, and any page that imports the virtual modules, up to date without reloading them. */
  async function refresh(server: ViteDevServer): Promise<void> {
    if (!announced) return;
    await ensureTokenInputs();
    const next = currentKnowledge();
    if (loadedTokenGeneration !== null && loadedTokenGeneration !== next.tokenGeneration) {
      loadedTokenGeneration = next.tokenGeneration;
      await hotUpdate(server, RESOLVED_TOKENS_ID);
    }
    if (framework && loadedContracts !== null && loadedContracts !== next.contracts) {
      loadedContracts = next.contracts;
      await hotUpdate(server, resolvedFrameworkModule()!);
    }
    for (const [id, loaded] of loadedSheets) {
      const inputs = sheetInputs(id);
      if (inputs === loaded) continue;
      loadedSheets.set(id, inputs);
      await hotUpdate(server, id);
    }
    if (next.tokenGeneration === announced.tokenGeneration && next.contracts === announced.contracts) return;
    announced = next;
    revision += 1;
    reload.publish();
  }

  /** Vite reloads the whole page for a module nothing imports or accepts, so such a module is only marked stale. */
  async function hotUpdate(server: ViteDevServer, id: string): Promise<void> {
    const module = server.moduleGraph.getModuleById(id);
    if (!module) return;
    server.moduleGraph.invalidateModule(module);
    if (module.importers.size > 0 || module.isSelfAccepting) await server.reloadModule(module);
  }

  function noteStylesheet(file: string, read: () => string | Promise<string>): void {
    changedStylesheets.set(stripCssQuery(file), read);
    stylesheetsChanged = true;
    noteChange();
  }

  function noteChange(): void {
    tokenInputsStale = true;
    scheduleRefresh();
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
      ...(framework ? { componentCatalog: framework.isProjectRead() ? "complete" as const : "partial" as const } : {}),
    };
  }

  function componentSheetEnabled(): boolean {
    return framework !== null
      && framework.adapter.sheetModule !== null
      && command === "serve"
      && options.componentSheet !== false;
  }

  async function discoverSheetStyles(): Promise<string[]> {
    if (!root || !devServer) return [];
    const override = options.componentSheet;
    if (override && override.styles && override.styles.length > 0) return override.styles;
    const htmlFile = join(root, "index.html");
    const pageModules = framework?.pageModules() ?? [];
    let source: string;
    try {
      source = readFileSync(htmlFile, "utf8");
    } catch {
      // The app draws its pages itself, so the code that does is where they start.
      source = pageModules.map((file) => `<script type="module" src="/@fs/${file.replace(/^\//, "")}"></script>`).join("\n");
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
      drawsPage: (file) => pageModules.includes(file),
    });
    return files.map((file) => `/@fs/${file.replace(/^\//, "")}`);
  }

  function sheetWrapperFile(): string | null {
    if (!root || !framework) return null;
    const configured = options.componentSheet ? options.componentSheet.wrapper : undefined;
    return findSheetWrapperFile(framework.adapter, root, configured, (file) => existsSync(file) && statSync(file).isFile());
  }

  function sheetContracts(id: string): readonly ComponentContract[] {
    const componentId = componentSheetModuleTarget(id) ?? null;
    const catalog = componentContractCatalog();
    return componentId === null ? catalog : catalog.filter((contract) => contract.componentId === componentId);
  }

  function sheetInputs(id: string): string {
    return JSON.stringify([sheetWrapperFile(), sheetContracts(id)]);
  }

  async function serializeComponentSheet(id: string): Promise<string> {
    await ensureProjectRead();
    loadedSheets.set(id, sheetInputs(id));
    const wrapper = sheetWrapperFile();
    return serializeComponentSheetEntry({
      ...(framework ? { framework: framework.adapter } : {}),
      contracts: sheetContracts(id),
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

  /** For what lists or renders components the app may not have loaded. */
  async function ensureProjectRead(): Promise<void> {
    if (framework && !framework.isProjectRead()) await framework.readProject();
  }

  function componentContractCatalog(): readonly ComponentContract[] {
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
    api: { reload, manifest: buildClientManifest } satisfies NudgeUiViteApi,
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
      framework?.onContractsChanged(scheduleRefresh);
      const refreshSheets = (file: string): void => {
        if (root && framework && isSheetWrapperFile(framework.adapter, file, root)) scheduleRefresh();
      };
      server.watcher?.on("add", refreshSheets);
      server.watcher?.on("unlink", refreshSheets);
      server.httpServer?.once("close", () => {
        if (refreshTimer) clearTimeout(refreshTimer);
        reload.close();
        framework?.dispose();
      });
      const sourceRevision = createSourceRevision(() => root);
      watchSourceRevision(server.watcher, sourceRevision);
      const reservedRoutes = createReservedRoutes({
        root: () => root ?? process.cwd(),
        manifest: () => buildClientManifest(),
        reload,
        transformHtml: (url, html) => server.transformIndexHtml(url, html),
        library: componentSheetEnabled,
        readComponents: () => void framework?.readProject(),
        sourceRevision: () => sourceRevision.value(),
      });
      // Vite puts its base path in front of every address in the pages it handles, Nudge's own included.
      const basedPrefix = `${server.config?.base ?? "/"}${NUDGE_UI_ROUTE_PREFIX.slice(1)}`;
      server.middlewares?.use(async (request, response, next) => {
        if (request.url?.startsWith(basedPrefix)) {
          request.url = `${NUDGE_UI_ROUTE_PREFIX}${request.url.slice(basedPrefix.length)}`;
        }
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
          const hotReload = await server.pluginContainer.resolveId(REACT_ROUTER_HOT_RELOAD_ID);
          response.end(request.method === "HEAD" ? undefined : await server.transformIndexHtml(
            request.url ?? pathname,
            createComponentSheetDocument(
              new URL(request.url ?? pathname, "http://nudge.local").searchParams.get("component"),
              hotReload ? [`/@id/__x00__${REACT_ROUTER_HOT_RELOAD_ID}`] : [],
            ),
          ));
          return;
        }
        next();
      });
      const stylesheetChanged = (file: string): void => {
        if (CSS_EXT.test(file) && isHostSource(file)) noteStylesheet(file, () => readFileSync(file, "utf8"));
      };
      server.watcher?.on("add", stylesheetChanged);
      server.watcher?.on("unlink", stylesheetChanged);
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
        // A page that imports the tokens can ask before it has loaded a stylesheet.
        if (command === "serve" && activeHostCssFiles.size === 0) await transformStylesheets(discoveredHostCssFiles);
        const runtime = buildRuntimeSnapshot();
        announced ??= currentKnowledge();
        loadedTokenGeneration = runtime.tokenGeneration;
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
        return serializeComponentSheet(id);
      }
      if (framework && id === resolvedFrameworkModule()) {
        if (command === "build" && !demoBuild) return framework.serializeVirtualModule([]);
        await ensureProjectRead();
        announced ??= currentKnowledge();
        loadedContracts = framework.contracts();
        return framework.serializeVirtualModule(loadedContracts);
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
          noteCompiledStylesheet(id, code, "authored");
          return null;
        }
        if (!framework) return null;
        if (command === "serve" && framework.owns(id) && isHostSource(id)) sites.seed(id, code);
        return framework.transform({
          resolve: async (specifier, importer) => {
            const resolved = await this.resolve(specifier, importer, { skipSelf: true });
            return resolved ? stripCssQuery(resolved.id) : null;
          },
          ...(command === "serve" && options.demo !== true ? { page: pageScripts } : {}),
        }, code, id);
      },
    },
    transformIndexHtml(html) {
      if (!enabled) return;
      const headScript = framework?.documentHeadScript;
      // The static demo build imports the virtual module from the app entry; Vite cannot preserve the dev HTML URL.
      if (demoBuild) return headScript ? prependToHead(html, frameworkHeadTag(headScript)) : undefined;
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
        for (const module of ctx.modules) ctx.server.moduleGraph.invalidateModule(module);
        publishedThemeContractLoaded = false;
        noteChange();
      } else if (framework?.owns(ctx.file)) {
        try {
          const code = await ctx.read();
          // Sent ahead of Vite's own update, so edits have moved by the time the new code renders.
          reportSiteMoves(ctx.server, ctx.file, code);
          framework.observe(ctx.file, code);
        } catch {
          framework.forget(ctx.file);
        }
        if (ctx.modules.length > 0) changedComponents.add(ctx.file);
        noteChange();
      } else if (CSS_EXT.test(ctx.file)) {
        noteStylesheet(ctx.file, () => ctx.read());
      }
    },
  };

  // Tailwind's generator is a pre-transform hook, so this companion stays in Vite's normal group: after every pre plugin regardless of user order, and before Vite's CSS-post wrapper.
  const transformedCssObserver: Plugin = {
    name: "nudge-ui:transformed-css",
    apply: "serve",
    transform(code, id) {
      if (!enabled || command !== "serve" || !CSS_EXT.test(id)) return null;
      noteCompiledStylesheet(id, code, "transformed");
      const virtual = devServer?.moduleGraph.getModuleById(RESOLVED_TOKENS_ID);
      if (virtual) devServer?.moduleGraph.invalidateModule(virtual);
      return null;
    },
  };

  return [plugin, transformedCssObserver];
}
