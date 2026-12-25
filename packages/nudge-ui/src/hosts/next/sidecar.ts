import { createReloadStream, createReservedRoutes } from "../../project/routes.ts";
import { createSourceRevision } from "../../project/sourceRevision.ts";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  buildManifest,
  type NudgeUiManifest,
  type NudgeUiTokenSnapshot,
} from "./manifest.ts";
import type { ComponentContract } from "../../compiler/index.ts";
import { createComponentCatalog } from "../componentFramework/catalog.ts";
import { reactComponentFramework } from "../componentFramework/react.ts";
import { nextSheetPaths, writeSheetDefinition } from "./componentSheet.ts";
import {
  createProjectFileWatcher,
  type ProjectFileChange,
} from "../../project/files.ts";
import { stylingSystemLabel } from "../../css/dialects/index.ts";
import { createProjectTokenSnapshot } from "../../project/tokens.ts";
import { NUDGE_UI_ROUTE_PREFIX } from "../../transport/index.ts";
import { automationManifestFields } from "../environment.ts";

const STATE_DIR_SEGMENT = ".next";

export interface SidecarHandle {
  port: number;
  close: () => Promise<void>;
  publishRevision: (revision: number) => void;
}

interface GlobalSidecarEntry {
  starting?: Promise<SidecarHandle>;
}

const GLOBAL_KEY = Symbol.for("nudge-ui/next/sidecar");

function globalState(key: string): GlobalSidecarEntry {
  // SAFETY: The GLOBAL_KEY symbol names the one global slot this module owns and writes itself.
  const holder = globalThis as typeof globalThis & { [GLOBAL_KEY]?: Map<string, GlobalSidecarEntry> };
  if (!holder[GLOBAL_KEY]) holder[GLOBAL_KEY] = new Map();
  let entry = holder[GLOBAL_KEY].get(key);
  if (!entry) {
    entry = {};
    holder[GLOBAL_KEY].set(key, entry);
  }
  return entry;
}

function stateDirFor(root: string): string {
  return join(root, STATE_DIR_SEGMENT);
}

function portFilePath(root: string): string {
  return join(stateDirFor(root), "nudge-ui-sidecar.json");
}

const SCAN_MAX_SOURCES = 5000;
const EXCLUDED_SOURCE = /[\\/](?:node_modules|\.next|\.nudge)[\\/]/;

function hasWorkspaceManifest(directory: string): boolean {
  if (existsSync(join(directory, "pnpm-workspace.yaml"))) return true;
  try {
    // SAFETY: The parsed JSON shape is validated by the Array.isArray guards below before use.
    const packageJson = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as {
      workspaces?: unknown;
    };
    if (Array.isArray(packageJson.workspaces)) return true;
    if (typeof packageJson.workspaces !== "object" || packageJson.workspaces === null) return false;
    // SAFETY: The packages field is validated by Array.isArray before use.
    const packages = (packageJson.workspaces as { packages?: unknown }).packages;
    return Array.isArray(packages);
  } catch {
    return false;
  }
}

const MAX_WORKSPACE_SEARCH_DEPTH = 5;

/** Bounded upward walk; never promotes the filesystem root, so a stray manifest at `/` cannot become the scan root. */
function nearestWorkspaceRoot(root: string): string {
  let directory = root;
  for (let depth = 0; depth <= MAX_WORKSPACE_SEARCH_DEPTH; depth += 1) {
    if (hasWorkspaceManifest(directory)) {
      if (dirname(directory) === directory) return root;
      return directory;
    }
    const parent = dirname(directory);
    if (parent === directory) return root;
    directory = parent;
  }
  return root;
}

async function tokenScanRoots(root: string, sourceRoots: readonly string[] = []): Promise<string[]> {
  const workspaceRoot = nearestWorkspaceRoot(root);
  const configuredRoots = sourceRoots.map((sourceRoot) => resolve(root, sourceRoot));
  const canonicalRoots = await Promise.all(
    [root, workspaceRoot, ...configuredRoots].map((scanRoot) =>
      realpath(scanRoot).catch(() => scanRoot)),
  );
  return [...new Set(canonicalRoots)];
}

function isWithinRoot(root: string, candidate: string): boolean {
  const pathFromRoot = relative(root, candidate);
  return pathFromRoot === ""
    || (!pathFromRoot.startsWith(`..${sep}`)
      && pathFromRoot !== ".."
      && !isAbsolute(pathFromRoot));
}

/** Null unless the size is stable across the read: truncate-then-write editors can expose a valid prefix. */
function readStableSource(absolutePath: string): { source: string } | null {
  try {
    const sizeBefore = statSync(absolutePath).size;
    const source = readFileSync(absolutePath, "utf8");
    if (statSync(absolutePath).size !== sizeBefore || Buffer.byteLength(source) !== sizeBefore) {
      return null;
    }
    return { source };
  } catch {
    return null;
  }
}

export function clearStaleSidecarState(root: string): void {
  try {
    // SAFETY: The JSON.parse result is validated by the typeof guard below before use.
    const raw = JSON.parse(readFileSync(portFilePath(root), "utf8")) as { pid?: number };
    if (typeof raw.pid === "number" && raw.pid !== process.pid) {
      rmSync(portFilePath(root), { force: true });
    }
  } catch {
  }
}

export interface SidecarOptions {
  manifest?: NudgeUiManifest;
  sourceRoots?: readonly string[];
  tokens?: boolean;
  typeAwareComponents?: boolean;
  componentMetadata?: readonly ComponentContract[];
  componentSheet?: { wrapper?: string };
}

export async function ensureSidecar(
  root: string,
  options: SidecarOptions = {},
): Promise<SidecarHandle> {
  // Watchers report REAL paths; on macOS the textual form can differ from root (/tmp -> /private/tmp), so canonicalize once and derive everything from fsRoot.
  const fsRoot = await realpath(root).catch(() => root);
  const scanRoots = await tokenScanRoots(fsRoot, options.sourceRoots);
  const state = globalState(
    `${options.tokens ? "tokens" : "manifest"}:${fsRoot}:${scanRoots.join("|")}`,
  );
  // The settled promise is the handle cache: callers replay it until close or failure clears the slot.
  if (state.starting) return state.starting;

  const starting = (async () => {
    let generation = 0;
    const reload = createReloadStream(() => generation);

    const framework = reactComponentFramework;
    const catalog = createComponentCatalog(framework, {
      root: () => fsRoot,
      isHostSource: (file) => isWithinRoot(fsRoot, file) && !EXCLUDED_SOURCE.test(file),
      catalogPath: (file) => relative(fsRoot, file).split(sep).join("/"),
      warn: (message) => console.warn(message),
    }, {
      ...(options.componentMetadata ? { componentMetadata: options.componentMetadata } : {}),
      typeAware: options.typeAwareComponents !== false,
      maxScannedFiles: SCAN_MAX_SOURCES,
    });
    const postedContracts = new Map<string, ComponentContract[]>();
    const sheetPaths = options.componentSheet ? nextSheetPaths(fsRoot) : null;
    let contractsTimer: NodeJS.Timeout | null = null;
    const flushContracts = (): void => {
      if (contractsTimer) clearTimeout(contractsTimer);
      contractsTimer = null;
      const contracts = [...catalog.contracts(), ...[...postedContracts.values()].flat()];
      manifest.runtime.componentContracts = contracts;
      // Every component has a sheet, so a definition from an earlier run beats one with only some of them.
      if (sheetPaths && catalog.isComplete()) {
        try {
          writeSheetDefinition({
            framework,
            root: fsRoot,
            definition: sheetPaths.definition,
            contracts,
            ...(options.componentSheet?.wrapper ? { wrapper: options.componentSheet.wrapper } : {}),
          });
        } catch (error) {
          console.warn(`[nudge-ui] Could not update the component sheet module: ${String(error)}`);
        }
      }
      generation += 1;
      reload.publish();
    };
    const scheduleFlush = (): void => {
      if (!contractsTimer) contractsTimer = setTimeout(flushContracts, 120);
    };
    catalog.onContractsChanged(scheduleFlush);

    const observeSource = (absolutePath: string): boolean => {
      const stable = readStableSource(absolutePath);
      if (!stable) return false;
      try {
        catalog.observe(absolutePath, stable.source);
      } catch {
      }
      return true;
    };

    let manifest: NudgeUiManifest = options.manifest ?? buildManifest({ root });

    const additionalTokenRoots = scanRoots.filter((scanRoot) => scanRoot !== fsRoot);
    const tokenSnapshotOptions = {
      rootDirectory: fsRoot,
      generationLabel: "nextjs-token",
      ...(additionalTokenRoots.length > 0 ? { additionalRootDirectories: additionalTokenRoots } : {}),
    };

    const applySnapshot = (snapshot: NudgeUiTokenSnapshot): void => {
      manifest.runtime.tokenCatalog = snapshot.tokenCatalog;
      manifest.runtime.tokens = snapshot.tokens;
      manifest.runtime.tokenDiagnostics = snapshot.tokenDiagnostics;
      manifest.runtime.tokenGeneration = snapshot.tokenGeneration;
      manifest.runtime.stylingDialects = snapshot.stylingDialects;
      manifest.runtime.stylingSystem = stylingSystemLabel(snapshot.stylingDialects);
    };

    const receiveContracts = (file: string, contracts: unknown[]): void => {
      const absolutePath = resolve(fsRoot, file);
      if (observeSource(absolutePath)) {
        postedContracts.delete(file);
      } else if (contracts.length === 0) {
        postedContracts.delete(file);
        catalog.forget(absolutePath);
      } else {
        // SAFETY: postings are the loader's serialized output of the same extractor contract.
        postedContracts.set(file, contracts as ComponentContract[]);
      }
      scheduleFlush();
    };

    // Next.js compiles out of process, so the sidecar's revision is its coarse signal that application source changed.
    const sourceRevision = createSourceRevision(() => undefined);
    const reservedRoutes = createReservedRoutes({
      root: () => fsRoot,
      manifest: () => ({ ...manifest, revision: generation, ...automationManifestFields() }),
      library: () => sheetPaths !== null,
      reload,
      sourceRevision: () => `${sourceRevision.value()}:${generation}`,
    });
    const server: Server = createServer((req, res) => {
      if (receiveContractPosting(req, res, receiveContracts)) return;
      void reservedRoutes(req, res).then((handled) => {
        if (!handled) res.writeHead(404).end();
      }).catch(() => {
        if (res.headersSent) res.destroy();
        else res.writeHead(500).end();
      });
    });

    const port = await new Promise<number>((resolvePort, rejectPort) => {
      server.once("error", rejectPort);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (address && typeof address === "object") resolvePort(address.port);
        else rejectPort(new Error("nudge-ui sidecar failed to report its port"));
      });
    });

    try {
      mkdirSync(stateDirFor(root), { recursive: true });
      writeFileSync(portFilePath(root), `${JSON.stringify({ pid: process.pid, port })}\n`);
    } catch {
    }

    const watchers: Array<{ close: () => Promise<void> }> = [];
    void catalog.readProject();
    if (options.tokens) {
      try {
        applySnapshot(await createProjectTokenSnapshot(tokenSnapshotOptions));
      } catch {
      }
      generation += 1;

      const settleTokens = async (): Promise<void> => {
        try {
          applySnapshot(await createProjectTokenSnapshot(tokenSnapshotOptions));
        } catch {
        }
        flushContracts();
      };

      const settleProjectChanges = async (
        changes: readonly ProjectFileChange[],
      ): Promise<void> => {
        let needsContractRescan = false;
        // Deletions must prune stale controls; mid-write reads are skipped and retried on the next settled batch.
        for (const change of changes) {
          const normalized = change.absolutePath.split("\\").join("/");
          // fs.watch can report a directory or omit the filename, leaving the source unknown; a bounded rescan is then the only way to stay coherent.
          if (!catalog.owns(normalized)) {
            needsContractRescan = true;
            continue;
          }
          postedContracts.delete(relative(fsRoot, normalized).split(sep).join("/"));
          if (change.kind === "remove") {
            catalog.forget(normalized);
            continue;
          }
          if (!observeSource(change.absolutePath)) needsContractRescan = true;
        }

        if (needsContractRescan) void catalog.readProject();

        await settleTokens();
      };

      const additionalRoots = scanRoots.filter(
        (scanRoot) => scanRoot !== fsRoot && !isWithinRoot(fsRoot, scanRoot),
      );
      const outerAdditionalRoots = additionalRoots
        .sort((a, b) => a.length - b.length)
        .filter((scanRoot, index, list) =>
          !list.slice(0, index).some((outer) => isWithinRoot(outer, scanRoot)));
      const appWatcher = createProjectFileWatcher({
        rootDirectory: fsRoot,
        debounceMs: 60,
        onSettled: settleProjectChanges,
      });
      await appWatcher.start();
      watchers.push(appWatcher);
      for (const tokenRoot of outerAdditionalRoots) {
        const watcher = createProjectFileWatcher({
          rootDirectory: tokenRoot,
          debounceMs: 60,
          onSettled: async (changes) => {
            const outside = isWithinRoot(tokenRoot, fsRoot)
              ? changes.filter((change) => !isWithinRoot(fsRoot, change.absolutePath))
              : changes;
            if (outside.length === 0) return;
            await settleTokens();
          },
        });
        await watcher.start();
        watchers.push(watcher);
      }
    }

    const handle: SidecarHandle = {
      port,
      publishRevision(revision: number): void {
        generation = revision;
        reload.publish();
      },
      close(): Promise<void> {
        if (!server.listening) {
          state.starting = undefined;
          return Promise.resolve();
        }
        reload.close();
        void Promise.all(watchers.map((watcher) => watcher.close().catch(() => {})));
        if (contractsTimer) clearTimeout(contractsTimer);
        catalog.dispose();
        rmSync(portFilePath(root), { force: true });
        state.starting = undefined;
        const closeServer = new Promise<void>((resolveClose, rejectClose) => {
          server.close((error) => (error ? rejectClose(error) : resolveClose()));
        });
        return closeServer.then(() => undefined);
      },
    };

    return handle;
  })();

  // A failed start must not wedge the HMR-surviving singleton; clear only its own slot.
  starting.catch(() => {
    if (state.starting === starting) state.starting = undefined;
  });
  state.starting = starting;
  return starting;
}

function receiveContractPosting(
  req: IncomingMessage,
  res: ServerResponse,
  receiveContracts: (file: string, contracts: unknown[]) => void,
): boolean {
  const url = (req.url ?? "").split("?")[0];
  if (url !== `${NUDGE_UI_ROUTE_PREFIX}contracts` || req.method !== "POST") return false;
  let body = "";
  req.on("data", (chunk) => {
    body += chunk;
    if (body.length > 5 * 1024 * 1024) req.destroy();
  });
  req.on("end", () => {
    try {
      // SAFETY: The JSON.parse result is validated by the typeof/Array.isArray guards below before use.
      const parsed = JSON.parse(body) as { file?: string; contracts?: unknown[] };
      if (typeof parsed.file !== "string" || !Array.isArray(parsed.contracts)) {
        res.writeHead(400).end();
        return;
      }
      receiveContracts(parsed.file, parsed.contracts);
      res.writeHead(204).end();
    } catch {
      res.writeHead(400).end();
    }
  });
  return true;
}
