import {
  bootstrapNudgeUi,
  configureNudgeUiRuntime,
  setInspectorOpen,
  unmountInspector,
} from "./index.ts";
import { releaseLease } from "./canvas/workspaceLease.ts";
import { enablePageSurface } from "./canvas/pageSurface.ts";
import { getDraftCode, subscribeActiveDraftChanges } from "./drafts/store.ts";
import { setNudgeUiHostDevFlag } from "./runtime/devFlag.ts";
import { configureInspectorStorage, type InspectorStorage } from "./runtime/inspectorStorage.ts";
import { configureSystemFontSource, type SystemFontSource } from "./runtime/systemFonts.ts";
import { configureTabCaptureSource, type TabCaptureSource } from "./sketch/tabCapture.ts";
import { preferAdoptedStylesheets } from "./runtime/ownedStylesheets.ts";
import { enableInspectionPerformanceDiagnostics } from "./inspection/performanceDiagnostics.ts";
import { installSourceMarks } from "./runtime/sourceMarks.ts";
import { installLazyRuntimeIdentity } from "./runtime/staticHtmlRuntimeIdentity.ts";
import { describeSelectionAgain } from "./selection/selectionStore.ts";
import { stylesheetText } from "./tokens/resolution/crossOriginStylesheets.ts";
import { createTokenInventory } from "../css/token-inventory/inventory.ts";
import type { InventoryDiagnostic, StylesheetArtifact } from "../css/token-inventory/types.ts";
import type { TokenCatalogDiagnostic, TokenDeclaration, TokenDefinition } from "../css/model/index.ts";
import type { NudgeUiRuntimeConfig } from "./runtime/runtimeConfig.ts";
import { followCode, newlyEditedCode } from "./workspace/followCode.ts";

export type { InspectorStorage } from "./runtime/inspectorStorage.ts";
export { createMirroredStorage } from "./runtime/inspectorStorage.ts";
export type { SystemFontAccess, SystemFontSource } from "./runtime/systemFonts.ts";
export type { TabCaptureSource } from "./sketch/tabCapture.ts";

const MOUNT_ID = "nudge-ui-root";
const LOADED_FLAG = "__NUDGE_UI_PAGE_INSPECTOR__";
const COMPUTED_ROOT_ID = "computed:root";

export interface PageInspectorOptions {
  storage?: InspectorStorage;
  systemFonts?: SystemFontSource;
  tabCapture?: TabCaptureSource;
  adoptStylesheets?: boolean;
}

/** Published on `window` so a second injection toggles the first instance. */
export interface PageInspectorHandle {
  toggle(): void;
  enablePerformanceDiagnostics(): void;
}

interface PageInspectorWindow extends Window {
  [LOADED_FLAG]?: PageInspectorHandle;
}

interface CollectedSheet {
  id: string;
  content?: string;
  readError?: string;
}

function isNudgeOwnedSheet(sheet: CSSStyleSheet): boolean {
  const owner = sheet.ownerNode;
  return owner instanceof Element && owner.hasAttribute("data-nudge-ui");
}

function sheetId(sheet: CSSStyleSheet, index: number, base: string): string {
  const owner = sheet.ownerNode;
  const viteId = owner instanceof HTMLElement ? owner.dataset.viteDevId : undefined;
  if (viteId) return viteId;
  if (sheet.href) {
    const url = new URL(sheet.href, base);
    return url.origin === new URL(base).origin ? url.pathname : url.href;
  }
  return `inline-style-${index + 1}`;
}

function serializeRules(sheet: CSSStyleSheet): string {
  return Array.from(sheet.cssRules, (rule) => rule.cssText).join("\n");
}

async function collectSheet(sheet: CSSStyleSheet, index: number, base: string): Promise<CollectedSheet> {
  const id = sheetId(sheet, index, base);
  try {
    return { id, content: serializeRules(sheet) };
  } catch {
    // The rule collector reads the same fetch, so the cascade and tokens see one copy of the sheet.
    const result = await stylesheetText(sheet, document);
    return "text" in result ? { id, content: result.text } : { id, readError: result.error };
  }
}

/** Root custom properties missing from readable stylesheets: CORS-blocked sheets, rejected scoped rules, or JS-set variables. */
function computedRootDeclarations(doc: Document, definedNames: Set<string>): string | null {
  const declarations: string[] = [];
  const view = doc.defaultView ?? window;
  for (const element of [doc.documentElement, doc.body]) {
    if (!element) continue;
    const style = view.getComputedStyle(element);
    for (let index = 0; index < style.length; index += 1) {
      const name = style.item(index);
      if (!name.startsWith("--") || definedNames.has(name)) continue;
      const value = style.getPropertyValue(name).trim();
      if (!value) continue;
      definedNames.add(name);
      declarations.push(`  ${name}: ${value};`);
    }
  }
  return declarations.length > 0 ? `:root {\n${declarations.join("\n")}\n}` : null;
}

function mapDiagnostic(diagnostic: InventoryDiagnostic): TokenCatalogDiagnostic {
  return {
    code: diagnostic.code,
    message: diagnostic.message,
    module: diagnostic.module ?? diagnostic.artifact ?? "document",
    ...(diagnostic.exportName !== undefined ? { exportName: diagnostic.exportName } : {}),
  };
}

type DocumentTokens = Pick<NudgeUiRuntimeConfig, "tokenCatalog" | "tokens" | "tokenDiagnostics" | "tokenGeneration">;

async function collectDocumentTokens(doc: Document): Promise<DocumentTokens> {
  const sheets = Array.from(doc.styleSheets).filter((sheet) => !isNudgeOwnedSheet(sheet));
  const collected = await Promise.all(sheets.map((sheet, index) => collectSheet(sheet, index, doc.location.href)));
  const inventory = createTokenInventory();
  for (const [order, sheet] of collected.entries()) {
    const artifact: StylesheetArtifact = {
      buildTool: "browser",
      id: sheet.id,
      stage: "authored",
      provenance: "project",
      order,
      ...(sheet.content !== undefined ? { content: sheet.content } : {}),
      ...(sheet.readError ? {
        diagnostics: [{
          code: "stylesheet-unreadable",
          message: `Stylesheet "${sheet.id}" could not be read: ${sheet.readError}`,
          module: sheet.id,
        }],
      } : {}),
    };
    inventory.apply(artifact);
  }
  const definedNames = new Set(inventory.snapshot().definitions.map((definition) => definition.cssName));
  const computed = computedRootDeclarations(doc, definedNames);
  if (computed) {
    inventory.apply({
      buildTool: "browser",
      id: COMPUTED_ROOT_ID,
      stage: "authored",
      provenance: "project",
      order: -1,
      content: computed,
    });
  }
  const snapshot = inventory.snapshot();
  return {
    tokenCatalog: snapshot.definitions.map((definition): TokenDefinition => ({
      ...definition,
      declarations: definition.declarations.map((declaration): TokenDeclaration => ({
        id: declaration.id,
        order: declaration.order,
        value: declaration.value,
        source: declaration.source,
        important: declaration.important,
        context: declaration.context,
      })),
    })),
    tokens: snapshot.tokens,
    tokenDiagnostics: snapshot.diagnostics.map(mapDiagnostic),
    tokenGeneration: `browser:${snapshot.generation}`,
  };
}

const NO_TOKENS: DocumentTokens = { tokenCatalog: [], tokens: [], tokenDiagnostics: [], tokenGeneration: "" };

function runtimeConfig(tokens: DocumentTokens): NudgeUiRuntimeConfig {
  return {
    projectId: `page:${location.origin}`,
    host: "static-html",
    framework: "HTML",
    stylingSystem: "CSS custom properties",
    stylingDialects: [],
    capabilities: { componentSemantics: false },
    features: { canvasIterations: false },
    componentContracts: [],
    ...tokens,
  };
}

function createMount(): HTMLElement {
  const mount = document.createElement("div");
  mount.id = MOUNT_ID;
  document.body.append(mount);
  return mount;
}

function installIdentity(): () => void {
  const stopIdentity = installLazyRuntimeIdentity(document);
  const marks = installSourceMarks(document, { onMarked: describeSelectionAgain, onChanged: followCode });
  window.addEventListener("focus", marks.lookAgain);
  let planned = false;
  // Also after loading the edits, which may be about older code than this page has. The rest of what was saved is there by then.
  const stopDrafts = subscribeActiveDraftChanges(() => {
    if (planned) return;
    planned = true;
    queueMicrotask(() => {
      planned = false;
      marks.meet(getDraftCode());
      followCode(newlyEditedCode(marks));
    });
  });
  return () => {
    stopDrafts();
    window.removeEventListener("focus", marks.lookAgain);
    marks.dispose();
    stopIdentity();
  };
}

function mountPageInspector(): () => void {
  let mount: HTMLElement | null = null;
  let stopIdentity: (() => void) | null = null;
  const enable = (): void => {
    setNudgeUiHostDevFlag(true);
    stopIdentity = installIdentity();
    mount = createMount();
    bootstrapNudgeUi(mount);
    setInspectorOpen(true);
  };
  const disable = (target: HTMLElement): void => {
    unmountInspector();
    stopIdentity?.();
    stopIdentity = null;
    releaseLease();
    setInspectorOpen(false);
    setNudgeUiHostDevFlag(false);
    target.remove();
    mount = null;
  };
  enable();
  return () => {
    if (mount) disable(mount);
    else enable();
  };
}

/** A second bundle copy in the same window toggles the first instance, whose stores own the UI. */
export async function startPageInspector(options: PageInspectorOptions = {}): Promise<void> {
  const target = window as PageInspectorWindow;
  const loaded = target[LOADED_FLAG];
  if (loaded) {
    loaded.toggle();
    return;
  }
  let toggle: (() => void) | null = null;
  target[LOADED_FLAG] = {
    toggle: () => toggle?.(),
    enablePerformanceDiagnostics: () => enableInspectionPerformanceDiagnostics(document),
  };
  if (options.storage) configureInspectorStorage(options.storage);
  if (options.systemFonts) configureSystemFontSource(options.systemFonts);
  if (options.tabCapture) configureTabCaptureSource(options.tabCapture);
  if (options.adoptStylesheets) preferAdoptedStylesheets();

  // Tokens can wait on cross-origin stylesheet fetches, so the panel mounts first.
  configureNudgeUiRuntime(runtimeConfig(NO_TOKENS));
  enablePageSurface();
  toggle = mountPageInspector();
  let tokens: DocumentTokens;
  try {
    tokens = await collectDocumentTokens(document);
  } catch (error) {
    console.warn("[nudge-ui] Could not read this page's design tokens.", error);
    return;
  }
  configureNudgeUiRuntime(runtimeConfig(tokens));
  console.info(
    `[nudge-ui] Inspector loaded with ${tokens.tokenCatalog.length} tokens`
      + (tokens.tokenDiagnostics.length > 0 ? ` and ${tokens.tokenDiagnostics.length} stylesheet diagnostics.` : "."),
    tokens.tokenDiagnostics,
  );
}
