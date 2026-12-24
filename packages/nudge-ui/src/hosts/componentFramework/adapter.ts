import type {
  ComponentCatalog,
  ComponentContract,
  ComponentTracer,
  MarkedModule,
  PackageComponentImport,
} from "../../compiler/index.ts";
import type { ComponentFramework } from "../../inspector/componentSemantics/types.ts";
import type { NudgeUiRuntimeFramework } from "../../inspector/runtime/runtimeConfig.ts";
import type { ContractRunner } from "./typeAwareContracts.ts";

export interface FrameworkInstrumentOptions {
  instrumentComponents: boolean;
}

export interface ComponentFrameworkAdapter {
  readonly id: ComponentFramework;
  readonly label: NudgeUiRuntimeFramework;
  readonly sourceFile: RegExp;
  readonly singletonPackages: readonly string[];
  readonly singletonSpecifiers: readonly string[];
  /** The module that draws component sheets, with the app's own copy of the framework. */
  readonly sheetModule: string | null;
  readonly documentHeadScript: string | null;
  readonly sheetWrapperFiles: readonly string[];

  instrument(code: string, id: string, root: string | undefined, options: FrameworkInstrumentOptions): MarkedModule | null;
  createComponentTracer(): ComponentTracer;
  extractFileContracts(code: string, catalogPath: string): ComponentCatalog;
  collectPackageImports(code: string, file: string): PackageComponentImport[];
  extractPackageContracts(hostFile: string, imports: readonly PackageComponentImport[]): ComponentContract[];
  createTypeAwareRunner?(): ContractRunner;
  isServerOnlyModule?(code: string): boolean;
}
