import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parentPort } from "node:worker_threads";
import type ts from "typescript";
import type { ComponentContract } from "./componentContractTypes.ts";
import { extractComponentCatalog } from "./componentContracts.ts";
import {
  collectPackageComponentImports,
  extractPackageComponentContractCatalog,
  type PackageComponentImport,
} from "./packageComponentContracts.ts";
import { drawsPage } from "./pageScripts.ts";
import { extractProjectComponentContracts } from "./projectComponentContracts.ts";

export interface SourceRequest {
  readonly file: string;
  readonly catalogPath: string;
  /** Read from disk when absent. */
  readonly code?: string;
}

export interface SourceKnowledge {
  readonly contracts: readonly ComponentContract[];
  readonly wrapperIds: readonly string[];
  readonly packageImports: readonly PackageComponentImport[];
  readonly drawsPage: boolean;
}

/** Everything that parses project or package sources, so none of it runs on the dev server's own thread. */
export interface ContractTasks {
  /** Null for a source that cannot be read or parsed. */
  readSources(sources: readonly SourceRequest[]): (SourceKnowledge | null)[];
  packageContracts(root: string, imports: readonly PackageComponentImport[]): ComponentContract[];
  typeContracts(root: string, sources: readonly SourceRequest[]): ComponentContract[];
}

export interface ContractTaskRequest {
  readonly id: number;
  readonly task: keyof ContractTasks;
  readonly args: readonly unknown[];
}

export type ContractTaskResponse =
  | { readonly id: number; readonly result: unknown }
  | { readonly id: number; readonly error: string };

export function createContractTasks(): ContractTasks {
  let previous: ts.Program | undefined;
  return {
    readSources: (sources) => sources.map(({ file, catalogPath, code }) => {
      try {
        const source = code ?? readFileSync(file, "utf8");
        return {
          ...extractComponentCatalog(source, catalogPath),
          packageImports: collectPackageComponentImports(source, file),
          drawsPage: drawsPage(source),
        };
      } catch {
        return null;
      }
    }),
    packageContracts: (root, imports) => extractPackageComponentContractCatalog({
      hostFile: join(root, "__nudge_ui_package_contracts__.tsx"),
      imports,
    }),
    typeContracts(root, sources) {
      const catalogPaths = new Map(sources.map(({ file, catalogPath }) => [file, catalogPath]));
      const result = extractProjectComponentContracts({
        root,
        files: [...catalogPaths.keys()],
        oldProgram: previous,
        catalogPath: (file) => catalogPaths.get(file) ?? file,
      });
      previous = result.program;
      return result.contracts;
    },
  };
}

const port = parentPort;
if (port) {
  const tasks = createContractTasks();
  port.on("message", ({ id, task, args }: ContractTaskRequest) => {
    let response: ContractTaskResponse;
    try {
      // SAFETY: the runner pairs every task name with the arguments of that task.
      response = { id, result: (tasks[task] as (...values: readonly unknown[]) => unknown)(...args) };
    } catch (error) {
      response = { id, error: error instanceof Error ? error.stack ?? error.message : String(error) };
    }
    port.postMessage(response);
  });
}
