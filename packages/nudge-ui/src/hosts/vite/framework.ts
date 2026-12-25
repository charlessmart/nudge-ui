import { statSync } from "node:fs";
import { createRequire } from "node:module";
import type { Alias } from "vite";
import type { ComponentContract, InjectResult, PageScripts } from "../../compiler/index.ts";
import type { NudgeUiRuntimeConfig } from "../../inspector/clientManifest.ts";
import type { ComponentFrameworkAdapter } from "../componentFramework/adapter.ts";
import { createComponentCatalog } from "../componentFramework/catalog.ts";
import { projectModulesOnDisk } from "../componentFramework/projectModules.ts";
import { reactComponentFramework } from "../componentFramework/react.ts";

const packageRequire = createRequire(import.meta.url);

export interface ReactOptions {
  /** @deprecated Normal development clients no longer add React aliases. */
  skipReactAliases?: boolean;
  componentMetadata?: ComponentContract[];
  /** @deprecated Has no effect. Components are no longer wrapped, so none has to be declared safe. */
  compatibleComponentImports?: Readonly<Record<string, readonly string[]>>;
  /** @deprecated Has no effect. Components are no longer wrapped, so none has to be declared safe. */
  componentProtocols?: object;
  typeAwareComponents?: boolean;
}

export interface FrameworkHost {
  root(): string | undefined;
  isHostSource(id: string): boolean;
  catalogPath(id: string): string;
}

export interface FrameworkTransformContext {
  resolve(specifier: string, importer: string): Promise<string | null>;
  readonly page?: PageScripts;
}

const VITE_HOST_LABELS: Record<ComponentFrameworkAdapter["id"], NudgeUiRuntimeConfig["host"]> = {
  react: "vite-react",
};

export function createViteFrameworkSupport(
  framework: ComponentFrameworkAdapter,
  options: ReactOptions,
  host: FrameworkHost,
) {
  const catalog = createComponentCatalog(framework, {
    root: () => host.root(),
    isHostSource: (id) => host.isHostSource(id),
    catalogPath: (id) => host.catalogPath(id),
    warn: (message) => console.warn(message),
  }, {
    ...(options.componentMetadata ? { componentMetadata: options.componentMetadata } : {}),
    typeAware: options.typeAwareComponents !== false,
  });
  const tracer = framework.createComponentTracer();

  // Aliased so it resolves in a packed install, where the app's graph has never heard of it.
  const sheet = framework.sheetModule === null ? null : resolvePackageModule(framework.sheetModule);

  return {
    adapter: framework,
    hostLabel: VITE_HOST_LABELS[framework.id],
    framework: framework.label,
    virtualModuleId: "virtual:nudge-ui-components",
    documentHeadScript: framework.documentHeadScript,

    owns(id: string): boolean {
      return catalog.owns(id);
    },

    viteConfig(context: { projectRoot: string; demo: boolean; existingDedupe: readonly string[] }) {
      const demoAliases = context.demo && options.skipReactAliases !== true
        ? resolveSingletonAliases(context.projectRoot, framework.singletonSpecifiers)
        : [];
      const alias = [...demoAliases, ...(sheet ? sheetAliases(framework.sheetModule!, sheet) : [])];
      return {
        ...(sheet ? { optimizeDeps: { include: [framework.sheetModule!] } } : {}),
        resolve: {
          ...(alias.length > 0 ? { alias } : {}),
          dedupe: [...new Set([...context.existingDedupe, ...framework.singletonPackages])],
        },
      };
    },

    readProject(): Promise<void> {
      return catalog.readProject();
    },

    isProjectRead(): boolean {
      return catalog.isComplete();
    },

    onContractsChanged(listener: () => void): void {
      catalog.onContractsChanged(listener);
    },

    dispose(): void {
      catalog.dispose();
    },

    observe(id: string, code: string): void {
      catalog.observe(id, code);
    },

    forget(id: string): void {
      catalog.forget(id);
    },

    async transform(
      context: FrameworkTransformContext,
      code: string,
      id: string,
    ): Promise<InjectResult | null> {
      const isProjectSource = host.isHostSource(id);
      const isComponent = catalog.owns(id) && isProjectSource;
      if (isComponent) catalog.observe(id, code);

      const marked = framework.instrument(code, id, host.root(), {
        instrumentComponents: isProjectSource,
        ...(context.page ? { page: context.page } : {}),
      });
      return marked && marked.finish(await tracer.trace(marked.imported, id, projectModulesOnDisk({
        resolve: context.resolve,
        isProjectSource: host.isHostSource,
        sourcePath: host.catalogPath,
      })));
    },

    pageModules(): readonly string[] {
      return catalog.pageModules();
    },

    contracts(): readonly ComponentContract[] {
      return catalog.contracts();
    },

    serializeVirtualModule(contracts: readonly ComponentContract[]): string {
      return `export const componentContracts = ${JSON.stringify(contracts)};\n`
        + "export default componentContracts;\n";
    },
  };
}

export type FrameworkSupport = ReturnType<typeof createViteFrameworkSupport>;

export function createReactSupport(options: ReactOptions, host: FrameworkHost): FrameworkSupport {
  return createViteFrameworkSupport(reactComponentFramework, options, host);
}

function resolvePackageModule(specifier: string): string | null {
  try {
    return packageRequire.resolve(specifier);
  } catch {
    return null;
  }
}

/** Vite keeps its optimized copy until the lockfile or its config changes, so the config also names the build. */
function sheetAliases(specifier: string, path: string): Alias[] {
  return [
    { find: specifier, replacement: path },
    { find: `${specifier}/build`, replacement: String(statSync(path).mtimeMs) },
  ];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

function resolveSingletonAliases(projectRoot: string, specifiers: readonly string[]): Alias[] {
  const require = createRequire(`${projectRoot}/package.json`);
  const aliases: Alias[] = [];
  for (const specifier of specifiers) {
    try {
      aliases.push({ find: new RegExp(`^${escapeRegExp(specifier)}$`), replacement: require.resolve(specifier) });
    } catch {
    }
  }
  return aliases;
}
