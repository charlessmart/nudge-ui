import type {
  ComponentCatalog,
  ComponentContract,
  ComponentModuleAdapter,
  ComponentModuleProtocols,
  HostComponentPolicy,
  PackageComponentImport,
  ResolveHostComponentPolicyOptions,
} from "../../compiler/index.ts";
import type { SourceMap } from "magic-string";
import type { ComponentFramework } from "../../inspector/componentSemantics/types.ts";
import type { NudgeUiRuntimeFramework } from "../../inspector/runtime/runtimeConfig.ts";
import type { ContractRunner } from "./typeAwareContracts.ts";

export interface FrameworkInstrumentOptions {
  instrumentComponents: boolean;
  hostPolicy?: HostComponentPolicy;
  componentRuntimeModule?: string;
}

export interface FrameworkInstrumentResult {
  code: string;
  map: SourceMap | null;
  /** The exact single line prepended to bind the runtime, or null; hosts with a directive prologue relocate it. */
  prelude: string | null;
}

export interface ComponentFrameworkAdapter {
  readonly id: ComponentFramework;
  readonly label: NudgeUiRuntimeFramework;
  readonly sourceFile: RegExp;
  readonly singletonPackages: readonly string[];
  readonly singletonSpecifiers: readonly string[];
  readonly runtimeModules: {
    readonly components: string;
    readonly sheet: string | null;
  };
  readonly documentHeadScript: string | null;
  readonly sheetWrapperFiles: readonly string[];
  readonly defaultProtocols: ComponentModuleProtocols;

  instrument(code: string, id: string, root: string | undefined, options: FrameworkInstrumentOptions): FrameworkInstrumentResult | null;
  resolvePolicy(
    code: string,
    id: string,
    modules: ComponentModuleAdapter,
    options: ResolveHostComponentPolicyOptions,
  ): Promise<HostComponentPolicy>;
  extractFileContracts(code: string, catalogPath: string): ComponentCatalog;
  collectPackageImports(code: string, file: string): PackageComponentImport[];
  extractPackageContracts(hostFile: string, imports: readonly PackageComponentImport[]): ComponentContract[];
  createTypeAwareRunner?(): ContractRunner;
  isServerOnlyModule?(code: string): boolean;
}
