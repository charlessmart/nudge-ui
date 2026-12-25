import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import type { ComponentContract, PackageComponentImport } from "../../compiler/index.ts";
import { mergeComponentContracts } from "../../compiler/projectComponentContracts.ts";
import type { SourceKnowledge, SourceRequest } from "../../compiler/projectComponentContractsWorker.ts";
import { fingerprintSource } from "../../compiler/sourceFingerprint.ts";
import { listFiles } from "../../project/listFiles.ts";
import type { ComponentFrameworkAdapter } from "./adapter.ts";
import { selectTypeAwareRoots, type ContractRunner } from "./typeAwareContracts.ts";

export interface ComponentCatalogHost {
  root(): string | undefined;
  isHostSource(file: string): boolean;
  catalogPath(file: string): string;
  warn(message: string): void;
}

export interface ComponentCatalogOptions {
  componentMetadata?: readonly ComponentContract[];
  typeAware?: boolean;
  ignoredDirectories?: readonly string[];
  maxScannedFiles?: number;
}

export interface ComponentCatalog {
  readonly framework: ComponentFrameworkAdapter;
  owns(file: string): boolean;
  /** Notes a source the app loaded or somebody saved. It is read once things are quiet, so this costs the caller nothing. */
  observe(file: string, code: string): void;
  forget(file: string): void;
  /** Reads what the app has not loaded, or what changed since the last call, without holding up the server. */
  readProject(): Promise<void>;
  /** Whether `readProject` has finished once. */
  isComplete(): boolean;
  contracts(): readonly ComponentContract[];
  /** The files that draw the page, in an app without an `index.html`. */
  pageModules(): readonly string[];
  onContractsChanged(listener: () => void): void;
  dispose(): void;
}

const SKIPPED_DIRECTORIES = ["node_modules", ".git", ".next", ".nudge", "build"];
/** A page load compiles its files in a burst; reading them starts after it. */
const QUIET_MS = 300;
/** Small enough that taking in one answer never holds the server up. */
const SOURCES_PER_TASK = 200;

function stripQuery(id: string): string {
  return id.split(/[?#]/, 1)[0] ?? id;
}

function importKey(entry: PackageComponentImport): string {
  return `${entry.moduleSpecifier}#${entry.exportName}`;
}

export function createComponentCatalog(
  framework: ComponentFrameworkAdapter,
  host: ComponentCatalogHost,
  options: ComponentCatalogOptions = {},
): ComponentCatalog {
  const metadata = (options.componentMetadata ?? []).map((contract) => ({ ...contract, provenance: "package-manifest" as const }));
  const metadataIds = new Set(metadata.map((contract) => contract.componentId));
  const sources = new Map<string, SourceKnowledge>();
  /** By catalog path, which is what the type checker's contracts carry. */
  const checked = new Map<string, readonly ComponentContract[]>();
  /** Files that read differently since the checker last looked. */
  const outdated = new Set<string>();
  /** Null for an import that turned out to have no contract, so it is not looked up again. */
  const packages = new Map<string, ComponentContract | null>();
  /** Fingerprints of the sources the app loaded or somebody saved. */
  const observed = new Map<string, string>();
  const diskStamps = new Map<string, string>();
  /** Sources to read next, or to forget when null. */
  const waiting = new Map<string, string | null>();
  const warned = new Set<string>();
  const skipped = new Set([...SKIPPED_DIRECTORIES, ...(options.ignoredDirectories ?? [])]);
  let merged: readonly ComponentContract[] | null = null;
  let listener: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // One job at a time, so an older reading of a file never replaces a newer one.
  let work: Promise<void> = Promise.resolve();
  let projectRead: Promise<void> | null = null;
  let complete = false;
  let disposed = false;
  let typeCheckFailed = options.typeAware === false;
  /** Stays between saves and keeps the types of the loaded files warm. */
  let runner: ContractRunner | null = null;
  /** Holds the types of the whole project, so it is ended as soon as the project is read. */
  let projectRunner: ContractRunner | null = null;

  function warnOnce(message: string): void {
    if (disposed || warned.has(message)) return;
    warned.add(message);
    host.warn(message);
  }

  function changed(): void {
    merged = null;
    listener?.();
  }

  function enqueue(job: () => Promise<void>): Promise<void> {
    work = work.then(job).catch((error) => {
      warnOnce(`[nudge-ui] Component contracts could not be read. ${errorLine(error)}`);
    });
    return work;
  }

  function schedule(): void {
    if (disposed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void enqueue(readWaiting);
    }, QUIET_MS);
    timer.unref();
  }

  function drop(file: string): boolean {
    observed.delete(file);
    diskStamps.delete(file);
    checked.delete(host.catalogPath(file));
    outdated.delete(file);
    return sources.delete(file);
  }

  function takeWaiting(): { requests: SourceRequest[]; dropped: boolean } {
    const requests: SourceRequest[] = [];
    let dropped = false;
    for (const [file, code] of waiting) {
      if (code === null) dropped = drop(file) || dropped;
      else requests.push({ file, catalogPath: host.catalogPath(file), code });
    }
    waiting.clear();
    return { requests, dropped };
  }

  async function readWaiting(): Promise<void> {
    const root = host.root();
    if (!root || disposed) return;
    const { requests, dropped } = takeWaiting();
    if (dropped) changed();
    if (requests.length === 0) return;
    runner ??= framework.createContractRunner();
    try {
      await readSources(runner, root, requests);
      if (await checkTypes(runner, root, [...observed.keys()])) return;
    } catch (error) {
      runner.dispose();
      runner = null;
      throw error;
    }
    // The checker may have taken its worker down with it.
    runner.dispose();
    runner = null;
  }

  async function readSources(using: ContractRunner, root: string, requests: readonly SourceRequest[]): Promise<void> {
    let different = false;
    for (let start = 0; start < requests.length; start += SOURCES_PER_TASK) {
      const batch = requests.slice(start, start + SOURCES_PER_TASK);
      const results = await using.run("readSources", batch);
      for (const [index, { file }] of batch.entries()) {
        const knowledge = results[index];
        if (!knowledge || JSON.stringify(knowledge) === JSON.stringify(sources.get(file))) continue;
        sources.set(file, knowledge);
        outdated.add(file);
        different = true;
      }
    }
    const imports = [...usedPackageImports()].filter(([key]) => !packages.has(key)).map(([, entry]) => entry);
    if (imports.length > 0) {
      const contracts = await using.run("packageContracts", root, imports);
      for (const entry of imports) packages.set(importKey(entry), null);
      for (const contract of contracts) packages.set(`${contract.file}#${contract.name}`, contract);
    }
    if (different) changed();
  }

  /** False when the checker failed, after which it is not asked again. Files outside `files` keep what it said before. */
  async function checkTypes(using: ContractRunner, root: string, files: readonly string[]): Promise<boolean> {
    if (typeCheckFailed) return true;
    const { roots, truncated } = selectTypeAwareRoots([...files].sort(), root);
    if (truncated) {
      warnOnce(`[nudge-ui] Type-aware component contracts cover the ${roots.length} shallowest of ${files.length} component files.`);
    }
    const requests = roots.map((file) => ({ file, catalogPath: host.catalogPath(file) }));
    let contracts: readonly ComponentContract[];
    try {
      contracts = await using.run("typeContracts", root, requests);
    } catch (error) {
      warnOnce(`[nudge-ui] Type-aware component contracts are unavailable; using syntactic contracts. ${errorLine(error)}`);
      typeCheckFailed = true;
      return false;
    }
    const byFile = new Map<string, ComponentContract[]>(requests.map(({ catalogPath }) => [catalogPath, []]));
    for (const contract of contracts) byFile.get(contract.file)?.push(contract);
    let different = false;
    for (const [file, found] of byFile) {
      if (JSON.stringify(found) === JSON.stringify(checked.get(file) ?? [])) continue;
      checked.set(file, found);
      different = true;
    }
    // One that changed and is no longer among the roots has only its source to go by.
    const covered = new Set(roots);
    for (const file of files) {
      if (outdated.delete(file) && !covered.has(file) && checked.delete(host.catalogPath(file))) different = true;
    }
    if (different) changed();
    return true;
  }

  async function readWholeProject(): Promise<void> {
    const root = host.root();
    if (!root || disposed) return;
    const { requests, dropped } = takeWaiting();
    const files = await listFiles(root, {
      accepts: (name) => framework.sourceFile.test(name),
      skipsDirectory: (name) => skipped.has(name) || name.startsWith("dist"),
      ...(options.maxScannedFiles === undefined ? {} : { limit: options.maxScannedFiles }),
    });
    if (files.length === options.maxScannedFiles) {
      warnOnce(`[nudge-ui] Component contract scan stopped at ${files.length} sources; later files are read when they compile.`);
    }
    const present = new Set(files);
    const gone = [...sources.keys()].filter((file) => !present.has(file) && !existsSync(file));
    for (const file of gone) drop(file);
    if (dropped || gone.length > 0) changed();
    const fresh = new Set(requests.map(({ file }) => file));
    for (const file of files) {
      if (fresh.has(file) || !host.isHostSource(file)) continue;
      const info = await stat(file).catch(() => null);
      const stamp = `${info?.mtimeMs}:${info?.size}`;
      if (!info || diskStamps.get(file) === stamp) continue;
      diskStamps.set(file, stamp);
      requests.push({ file, catalogPath: host.catalogPath(file) });
    }
    if (requests.length > 0 && !disposed) {
      projectRunner = framework.createContractRunner();
      try {
        await readSources(projectRunner, root, requests);
        await checkTypes(projectRunner, root, [...sources.keys()]);
      } finally {
        projectRunner.dispose();
        projectRunner = null;
      }
    }
  }

  function usedPackageImports(): Map<string, PackageComponentImport> {
    const imports = new Map<string, PackageComponentImport>();
    for (const { packageImports } of sources.values()) {
      for (const entry of packageImports) {
        if (!framework.primitiveModules?.includes(entry.moduleSpecifier)) imports.set(importKey(entry), entry);
      }
    }
    return imports;
  }

  function mergeContracts(): readonly ComponentContract[] {
    const read = [...sources].sort(([left], [right]) => left < right ? -1 : 1).map(([, knowledge]) => knowledge);
    const fromPackages = [...usedPackageImports().keys()].sort()
      .map((key) => packages.get(key))
      .filter((contract): contract is ComponentContract => Boolean(contract) && !metadataIds.has(contract!.componentId));
    const syntactic = [...metadata, ...read.flatMap(({ contracts }) => contracts), ...fromPackages];
    const types = new Map([...checked.values()].flat().map((contract) => [contract.componentId, contract]));
    if (types.size === 0) return syntactic;
    const wrapperIds = new Set(read.flatMap((knowledge) => knowledge.wrapperIds));
    return mergeComponentContracts(syntactic, types, metadataIds)
      .map((contract) => contract.role || !wrapperIds.has(contract.componentId)
        ? contract
        : { ...contract, role: "wrapper" as const });
  }

  return {
    framework,

    owns(file) {
      return framework.sourceFile.test(file);
    },

    observe(id, code) {
      if (!framework.sourceFile.test(id) || !host.isHostSource(id)) return;
      const file = stripQuery(id);
      const fingerprint = fingerprintSource(code);
      if (observed.get(file) === fingerprint) return;
      observed.set(file, fingerprint);
      waiting.set(file, code);
      schedule();
    },

    forget(id) {
      const file = stripQuery(id);
      waiting.set(file, null);
      if (drop(file)) changed();
      schedule();
    },

    readProject() {
      projectRead ??= enqueue(async () => {
        // Cleared first: a call from here on may be about a file this reading has already passed.
        projectRead = null;
        try {
          await readWholeProject();
        } finally {
          if (!complete && !disposed) {
            complete = true;
            changed();
          }
        }
      });
      return projectRead;
    },

    isComplete() {
      return complete;
    },

    contracts() {
      merged ??= mergeContracts();
      return merged;
    },

    pageModules() {
      return [...sources].filter(([, { drawsPage }]) => drawsPage).map(([file]) => file).sort();
    },

    onContractsChanged(next) {
      listener = next;
    },

    dispose() {
      disposed = true;
      if (timer) clearTimeout(timer);
      runner?.dispose();
      projectRunner?.dispose();
    },
  };
}

function errorLine(error: unknown): string {
  return error instanceof Error ? error.message.split("\n")[0]! : String(error);
}
