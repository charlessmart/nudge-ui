import type { ComponentContract } from "../../compiler/index.ts";
import { NUDGE_UI_COMPONENTS_PATH } from "../../transport/index.ts";
import type { ComponentFrameworkAdapter } from "../componentFramework/adapter.ts";
import { reactComponentFramework } from "../componentFramework/react.ts";
import { serializeSheetDefinition, suggestedSheetWrapperFile } from "../componentFramework/sheet.ts";

export const VIRTUAL_COMPONENT_SHEET_ID = "virtual:nudge-ui-component-sheet";
export const RESOLVED_COMPONENT_SHEET_ID = `\0${VIRTUAL_COMPONENT_SHEET_ID}`;
const COMPONENT_SHEET_SCRIPT_SRC = `/@id/__x00__${VIRTUAL_COMPONENT_SHEET_ID}`;

/** React Router's plugin replaces React's, hot reload included, and starts it only from the pages the app draws. */
export const REACT_ROUTER_HOT_RELOAD_ID = "virtual:react-router/inject-hmr-runtime";

const STYLESHEET = /\.(?:css|scss|sass|less|styl|stylus|pcss|postcss)(?:$|[?#])/i;
const SCRIPT = /\.(?:[cm]?[jt]sx?)(?:$|[?#])/i;
const CSS_MODULE = /\.module\.[a-z]+(?:$|[?#])/i;
/** Styles written in script, as vanilla-extract has them: loading the module loads its CSS. */
const SCRIPTED_STYLESHEET = /\.css\.[cm]?[jt]s$/i;
const LINKED_STYLESHEET = /[?&]url(?:&|$)/i;
const NON_SIDE_EFFECT_QUERY = /[?&](?:inline|url|raw|worker|sharedworker)(?:&|$|=)/i;

export function componentSheetModuleTarget(id: string): string | null | undefined {
  const [base, query = ""] = id.split("?", 2) as [string, string?];
  if (base !== VIRTUAL_COMPONENT_SHEET_ID && base !== RESOLVED_COMPONENT_SHEET_ID) return undefined;
  return new URLSearchParams(query).get("component");
}

export function isComponentSheetRequest(pathname: string): boolean {
  return pathname === NUDGE_UI_COMPONENTS_PATH;
}

export function createComponentSheetDocument(
  componentId: string | null = null,
  scripts: readonly string[] = [],
): string {
  const src = componentId === null
    ? COMPONENT_SHEET_SCRIPT_SRC
    : `${COMPONENT_SHEET_SCRIPT_SRC}?component=${encodeURIComponent(componentId)}`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Components</title>
  </head>
  <body>
    <div id="root"></div>
${[...scripts, src].map((script) =>
  `    <script type="module" src="${script.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"></script>`).join("\n")}
  </body>
</html>
`;
}

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "");
}

export function extractModuleSpecifiers(code: string): string[] {
  const source = stripComments(code);
  const found: Array<{ index: number; specifier: string }> = [];
  const patterns = [
    /\bimport\s*(?:[\w*${}\s,]+?\s*from\s*)?["']([^"'\n]+)["']/g,
    /\bexport\s+(?:\*|\{[^}]*\})(?:\s+as\s+\w+)?\s+from\s*["']([^"'\n]+)["']/g,
    /\bimport\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(source))) {
      if (match[1]) found.push({ index: match.index, specifier: match[1] });
    }
  }
  return found.sort((a, b) => a.index - b.index).map((entry) => entry.specifier);
}

export function extractHtmlEntries(html: string): Array<
  | { kind: "module"; src: string }
  | { kind: "inline"; code: string }
  | { kind: "stylesheet"; href: string }
> {
  const entries: Array<{ index: number; value: ReturnType<typeof extractHtmlEntries>[number] }> = [];
  const scripts = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = scripts.exec(html))) {
    const attributes = match[1] ?? "";
    if (!/\btype\s*=\s*["']?module["']?/i.test(attributes)) continue;
    const src = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attributes);
    const value = src
      ? { kind: "module" as const, src: src[1] ?? src[2] ?? "" }
      : { kind: "inline" as const, code: match[2] ?? "" };
    entries.push({ index: match.index, value });
  }
  const links = /<link\b([^>]*)>/gi;
  while ((match = links.exec(html))) {
    const attributes = match[1] ?? "";
    if (!/\brel\s*=\s*["']?stylesheet["']?/i.test(attributes)) continue;
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attributes);
    const target = href?.[1] ?? href?.[2];
    if (target) entries.push({ index: match.index, value: { kind: "stylesheet", href: target } });
  }
  return entries.sort((a, b) => a.index - b.index).map((entry) => entry.value);
}

export interface SheetStyleGraphDependencies {
  read(file: string): string | null;
  resolve(specifier: string, importer: string): Promise<string | null>;
  isProjectSource(file: string): boolean;
  /** Whether the module draws the page. A stylesheet it imports as a URL is one it links. */
  drawsPage?(file: string): boolean;
}

function stripQuery(id: string): string {
  return id.split(/[?#]/, 1)[0] ?? id;
}

export async function collectSheetStyleImports(
  html: { file: string; source: string },
  dependencies: SheetStyleGraphDependencies,
): Promise<string[]> {
  const styles: string[] = [];
  const seenStyles = new Set<string>();
  const visited = new Set<string>();

  function addStyle(file: string): void {
    if (seenStyles.has(file)) return;
    seenStyles.add(file);
    styles.push(file);
  }

  async function visitSpecifiers(specifiers: readonly string[], importer: string): Promise<void> {
    for (const specifier of specifiers) {
      let resolved: string | null = null;
      try {
        resolved = await dependencies.resolve(specifier, importer);
      } catch {
      }
      if (!resolved || resolved.startsWith("\0")) continue;
      const file = stripQuery(resolved);
      if (STYLESHEET.test(resolved)) {
        const linked = LINKED_STYLESHEET.test(resolved) && dependencies.drawsPage?.(importer);
        if (CSS_MODULE.test(resolved) || (NON_SIDE_EFFECT_QUERY.test(resolved) && !linked)) continue;
        addStyle(file);
        continue;
      }
      if (SCRIPTED_STYLESHEET.test(file)) {
        addStyle(file);
        continue;
      }
      if (!SCRIPT.test(file) || !dependencies.isProjectSource(file)) continue;
      await visitFile(file);
    }
  }

  async function visitFile(file: string): Promise<void> {
    if (visited.has(file)) return;
    visited.add(file);
    const code = dependencies.read(file);
    if (code === null) return;
    await visitSpecifiers(extractModuleSpecifiers(code), file);
  }

  for (const entry of extractHtmlEntries(html.source)) {
    if (entry.kind === "module") await visitSpecifiers([entry.src], html.file);
    else if (entry.kind === "inline") await visitSpecifiers(extractModuleSpecifiers(entry.code), html.file);
    else await visitSpecifiers([entry.href], html.file);
  }
  return styles;
}

export interface ComponentSheetEntryInput {
  contracts: readonly ComponentContract[];
  styles: readonly string[];
  wrapper?: string | null;
  wrapperPath?: string;
  projectFile(contract: ComponentContract): string | null;
  framework?: ComponentFrameworkAdapter;
}

function fsSpecifier(file: string): string {
  return `/@fs/${file.replace(/\\/g, "/").replace(/^\//, "")}`;
}

export function serializeComponentSheetEntry(input: ComponentSheetEntryInput): string {
  const framework = input.framework ?? reactComponentFramework;
  const runtime = framework.sheetModule;
  if (runtime === null) throw new Error(`[nudge-ui] ${framework.label} has no component sheet renderer.`);
  return [
    ...input.styles.map((style) => `import ${JSON.stringify(style)};`),
    `import { mountComponentSheet } from ${JSON.stringify(runtime)};`,
    "mountComponentSheet({",
    ...serializeSheetDefinition({
      contracts: input.contracts,
      componentSpecifier(contract) {
        const file = input.projectFile(contract);
        return file === null ? contract.file : fsSpecifier(file);
      },
      wrapperSpecifier: input.wrapper ? fsSpecifier(input.wrapper) : null,
      wrapperPath: input.wrapperPath ?? suggestedSheetWrapperFile(framework),
    }),
    '  componentId: new URLSearchParams(window.location.search).get("component"),',
    "});",
    // Without this Vite reloads every open page, the app included, when a component's props change.
    // Nothing is unmounted first: Vite can announce one version twice, and only runs it the first time.
    "if (import.meta.hot) import.meta.hot.accept();",
    "",
  ].join("\n");
}
