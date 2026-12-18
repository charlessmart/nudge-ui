import { parse } from "@babel/parser";
import { isAbsolute, relative, sep } from "node:path";
import { createReactNativeComponentFramework } from "../componentFramework/reactNative.ts";

export interface ExpoTransformSettings {
  readonly root: string;
  readonly sourceRoots: readonly string[];
  /** Nudge UI's own package, which must never instrument itself when linked from a workspace. */
  readonly packageRoot: string;
  readonly primitiveModules: readonly string[];
  readonly bootstrap?: string | null;
}

export interface ExpoTransformTarget {
  readonly dev: boolean;
  readonly platform: string | null | undefined;
  readonly environment?: string | undefined;
}

export const EXPO_TRANSFORM_SETTINGS_ENV = "NUDGE_UI_EXPO_TRANSFORM";
export const EXPO_UPSTREAM_TRANSFORMER_ENV = "NUDGE_UI_EXPO_UPSTREAM_TRANSFORMER";

const JSX_SOURCE = /\.(?:tsx|jsx)$/;

export function readExpoTransformSettings(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ExpoTransformSettings | null {
  const raw = env[EXPO_TRANSFORM_SETTINGS_ENV];
  if (!raw) return null;
  try {
    // SAFETY: Each field is checked below before the value is used as settings.
    const parsed = JSON.parse(raw) as Partial<ExpoTransformSettings>;
    if (typeof parsed.root !== "string" || typeof parsed.packageRoot !== "string") return null;
    return {
      root: parsed.root,
      packageRoot: parsed.packageRoot,
      sourceRoots: Array.isArray(parsed.sourceRoots) ? parsed.sourceRoots.filter((value) => typeof value === "string") : [],
      primitiveModules: Array.isArray(parsed.primitiveModules)
        ? parsed.primitiveModules.filter((value) => typeof value === "string")
        : [],
      bootstrap: typeof parsed.bootstrap === "string" ? parsed.bootstrap : null,
    };
  } catch {
    return null;
  }
}

function isInside(directory: string, file: string): boolean {
  const path = relative(directory, file);
  return path === "" || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path));
}

export function isExpoProjectSource(file: string, settings: ExpoTransformSettings): boolean {
  if (!JSX_SOURCE.test(file)) return false;
  const normalized = file.split("\\").join("/");
  if (normalized.includes("/node_modules/") || normalized.includes("/.expo/") || normalized.includes("/.nudge/")) return false;
  if (isInside(settings.packageRoot, file)) return false;
  return isInside(settings.root, file) || settings.sourceRoots.some((root) => isInside(root, file));
}

/** Web dev bundles only (never native/production); server renders get identity only, without the browser runtime. */
export function transformExpoModuleSource(
  source: string,
  file: string,
  target: ExpoTransformTarget,
  settings: ExpoTransformSettings,
): string | null {
  if (!target.dev || target.platform !== "web") return null;
  if (!isExpoProjectSource(file, settings)) return null;
  const framework = createReactNativeComponentFramework(settings.primitiveModules);
  const server = target.environment === "node" || target.environment === "react-server";
  const result = framework.instrument(source, file, settings.root, { instrumentComponents: !server });
  if (!result) return null;
  const bootstrapImport = settings.bootstrap ? `import ${JSON.stringify(settings.bootstrap)};` : "";
  return result.prelude ? inlinePrelude(result.code, result.prelude, bootstrapImport) : result.code;
}

/**
 * Metro gets no input source map from a Babel transformer, so the prelude must not add a line: it moves onto the first
 * line, after any directive prologue (`"use dom"`, `"use client"`), keeping every later line where the author wrote it.
 * The bootstrap import leads it, so every instrumented module pulls the bootstrap into the graph; Expo's web
 * serializer drops `getPolyfills`, and `getModulesRunBeforeMainModule` only runs modules the graph already holds.
 */
function inlinePrelude(code: string, prelude: string, leading: string): string {
  if (!code.startsWith(prelude)) return code;
  const body = code.slice(prelude.length);
  const statement = `${leading}${prelude.trimEnd()}`;
  const offset = directivePrologueEnd(body);
  return `${body.slice(0, offset)}${statement}${body.slice(offset)}`;
}

function directivePrologueEnd(code: string): number {
  try {
    const ast = parse(code, { sourceType: "module", plugins: ["jsx", "typescript"], errorRecovery: true });
    const last = ast.program.directives.at(-1);
    return last?.end ?? 0;
  } catch {
    return 0;
  }
}
