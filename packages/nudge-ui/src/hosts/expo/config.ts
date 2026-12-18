import { realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { ComponentContract } from "../../compiler/index.ts";
import { REACT_NATIVE_PRIMITIVE_MODULES } from "../componentFramework/reactNative.ts";
import { reactComponentFramework } from "../componentFramework/react.ts";
import { isNudgeUiEnabled } from "../environment.ts";
import { writeExpoBootstrap } from "./bootstrap.ts";
import { ensureExpoDevServer, resolveSourceRoots, type ConnectMiddleware } from "./devServer.ts";
import {
  EXPO_TRANSFORM_SETTINGS_ENV,
  EXPO_UPSTREAM_TRANSFORMER_ENV,
  type ExpoTransformSettings,
} from "./transform.ts";

export interface NudgeUiExpoOptions {
  readonly enabled?: boolean;
  readonly projectRoot?: string;
  readonly sourceRoots?: readonly string[];
  readonly primitiveModules?: readonly string[];
  readonly typeAwareComponents?: boolean;
  readonly componentMetadata?: readonly ComponentContract[];
}

interface MetroResolution {
  readonly type: string;
}
interface MetroResolutionContext {
  readonly originModulePath: string;
  /** Metro's default resolver, which a custom `resolveRequest` calls to avoid recursing into itself. */
  readonly resolveRequest: MetroResolveRequest;
}
type MetroResolveRequest = (context: MetroResolutionContext, moduleName: string, platform: string | null) => MetroResolution;
interface MetroServer {
  readonly getBundler?: () => object;
}
type MetroEnhanceMiddleware = (middleware: ConnectMiddleware, server: MetroServer) => ConnectMiddleware;

export interface NudgeUiMetroConfig {
  readonly projectRoot?: string;
  readonly watchFolders?: readonly string[];
  readonly transformer?: { readonly babelTransformerPath?: string };
  readonly resolver?: { readonly resolveRequest?: MetroResolveRequest | null };
  readonly serializer?: {
    readonly getPolyfills?: (options: { platform: string | null }) => readonly string[];
    readonly getModulesRunBeforeMainModule?: (entryFilePath: string) => readonly string[];
  };
  readonly server?: { readonly enhanceMiddleware?: MetroEnhanceMiddleware };
}

/** Resolved from the package root so the path is the same from `src/` and `dist/`. */
const PACKAGE_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const BABEL_TRANSFORMER = join(PACKAGE_ROOT, "dist", "hosts", "expo", "babel-transformer.cjs");

function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function isInside(directory: string, file: string): boolean {
  const path = relative(directory, file);
  return path === "" || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path));
}

/** Wraps an Expo Metro config; outside development or when disabled it is untouched, so release builds receive nothing. */
export function withNudgeUi<T extends object>(config: T, options: NudgeUiExpoOptions = {}): T {
  if (process.env.NODE_ENV !== "development" || !isNudgeUiEnabled(options.enabled)) return config;
  // SAFETY: Consumers pass Metro's real config; this structural subset keeps the package typecheckable without Metro installed.
  const source = config as NudgeUiMetroConfig;
  const root = canonical(options.projectRoot ?? source.projectRoot ?? process.cwd());
  const packageRoot = canonical(PACKAGE_ROOT);
  const sourceRoots = resolveSourceRoots(root, options.sourceRoots).map(canonical);

  let bootstrap: string | null = null;
  try {
    bootstrap = writeExpoBootstrap(root);
  } catch (error) {
    console.warn(`[nudge-ui] Could not write the Expo web bootstrap: ${String(error)}`);
  }

  const settings: ExpoTransformSettings = {
    root,
    sourceRoots,
    packageRoot,
    primitiveModules: options.primitiveModules ?? REACT_NATIVE_PRIMITIVE_MODULES,
    bootstrap,
  };

  // Transform workers inherit the environment; Metro passes them no custom transformer options.
  process.env[EXPO_TRANSFORM_SETTINGS_ENV] = JSON.stringify(settings);
  const upstreamTransformer = source.transformer?.babelTransformerPath;
  if (upstreamTransformer && upstreamTransformer !== BABEL_TRANSFORMER) {
    process.env[EXPO_UPSTREAM_TRANSFORMER_ENV] = upstreamTransformer;
  }

  const server = ensureExpoDevServer({
    settings,
    ...(options.typeAwareComponents === false ? { typeAwareComponents: false } : {}),
    ...(options.componentMetadata ? { componentMetadata: options.componentMetadata } : {}),
  });

  const userEnhance = source.server?.enhanceMiddleware;
  const enhanceMiddleware: MetroEnhanceMiddleware = (metroMiddleware, metroServer) => {
    const inner = userEnhance ? userEnhance(metroMiddleware, metroServer) : metroMiddleware;
    return (request, response, next) => server.middleware(request, response, (error) => {
      if (error) next(error);
      else inner(request, response, next);
    });
  };

  const userPolyfills = source.serializer?.getPolyfills;
  const getPolyfills = (polyfillOptions: { platform: string | null }): readonly string[] => {
    const base = userPolyfills ? userPolyfills(polyfillOptions) : [];
    return polyfillOptions.platform === "web" && bootstrap ? [...base, bootstrap] : base;
  };

  // Expo SDK 54+ answers web polyfill requests itself and ignores the config's `getPolyfills`, so the
  // bootstrap is also registered to run before the main module. The bootstrap returns early without
  // `window` and `document`, so native bundles carry it but never execute it.
  const userRunBeforeMain = source.serializer?.getModulesRunBeforeMainModule;
  const getModulesRunBeforeMainModule = (entryFilePath: string): readonly string[] => {
    const base = userRunBeforeMain ? userRunBeforeMain(entryFilePath) : [];
    return bootstrap ? [...base, bootstrap] : base;
  };

  const userResolveRequest = source.resolver?.resolveRequest ?? null;
  const projectAnchor = join(root, "package.json");
  const singletons = reactComponentFramework.singletonPackages;
  const isSingleton = (name: string): boolean =>
    singletons.some((pkg) => name === pkg || name.startsWith(`${pkg}/`));
  // The component runtime imports React; resolved from Nudge UI's own folder it could load a second copy.
  const resolveRequest: MetroResolveRequest = (context, moduleName, platform) => {
    const fromNudgeUi = isSingleton(moduleName) && isInside(packageRoot, canonical(context.originModulePath));
    const effective = fromNudgeUi ? { ...context, originModulePath: projectAnchor } : context;
    return userResolveRequest
      ? userResolveRequest(effective, moduleName, platform)
      : context.resolveRequest(effective, moduleName, platform);
  };

  const watchFolders = [...(source.watchFolders ?? [])];
  // A workspace link puts Nudge UI outside the project; Metro bundles only files it watches.
  if (!isInside(root, packageRoot) && !watchFolders.some((folder) => isInside(canonical(folder), packageRoot))) {
    watchFolders.push(packageRoot);
  }

  const next: NudgeUiMetroConfig = {
    ...source,
    watchFolders,
    transformer: { ...source.transformer, babelTransformerPath: BABEL_TRANSFORMER },
    resolver: { ...source.resolver, resolveRequest },
    serializer: { ...source.serializer, getPolyfills, getModulesRunBeforeMainModule },
    server: { ...source.server, enhanceMiddleware },
  };
  // SAFETY: `next` spreads every caller field and replaces only fields Metro defines with compatible values.
  return next as T;
}
