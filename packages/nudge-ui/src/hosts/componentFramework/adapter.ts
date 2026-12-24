import type {
  ComponentCatalog,
  ComponentTracer,
  MarkedModule,
  PageScripts,
} from "../../compiler/index.ts";
import type { ComponentFramework } from "../../inspector/componentSemantics/types.ts";
import type { NudgeUiRuntimeFramework } from "../../inspector/runtime/runtimeConfig.ts";
import type { ContractRunner } from "./typeAwareContracts.ts";

export interface FrameworkInstrumentOptions {
  instrumentComponents: boolean;
  page?: PageScripts;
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
  /** Packages whose components are the platform's own elements, so they get no contracts. */
  readonly primitiveModules?: readonly string[];

  instrument(code: string, id: string, root: string | undefined, options: FrameworkInstrumentOptions): MarkedModule | null;
  createComponentTracer(): ComponentTracer;
  extractFileContracts(code: string, catalogPath: string): ComponentCatalog;
  createContractRunner(): ContractRunner;
  isServerOnlyModule?(code: string): boolean;
}
