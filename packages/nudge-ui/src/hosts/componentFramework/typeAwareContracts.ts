import { relative } from "node:path";
import { Worker } from "node:worker_threads";
import type {
  ContractTaskRequest,
  ContractTaskResponse,
  ContractTasks,
} from "../../compiler/projectComponentContractsWorker.ts";

export interface ContractRunner {
  run<Task extends keyof ContractTasks>(
    task: Task,
    ...args: Parameters<ContractTasks[Task]>
  ): Promise<ReturnType<ContractTasks[Task]>>;
  dispose(): void;
}

/** Beyond this one type program takes tens of seconds and gigabytes (1000 roots ~3s, 1 GB). */
export const MAX_TYPE_AWARE_ROOTS = 1500;

const NON_LIBRARY_SOURCE = /(?:^|[\\/])(?:__tests__|__mocks__|fixtures|e2e|\.storybook)(?:[\\/]|$)|\.(?:test|spec|stories)\.[cm]?[jt]sx?$|^nudge\.sheet\.[cm]?[jt]sx?$/;

export function selectTypeAwareRoots(
  files: readonly string[],
  root: string,
  limit = MAX_TYPE_AWARE_ROOTS,
): { roots: string[]; truncated: boolean } {
  const eligible = files.filter((file) => !NON_LIBRARY_SOURCE.test(relative(root, file)));
  if (eligible.length <= limit) return { roots: eligible, truncated: false };
  const depth = (file: string): number => file.split(/[\\/]/).length;
  const roots = eligible
    .map((file, index) => ({ file, index }))
    .sort((left, right) => depth(left.file) - depth(right.file) || left.index - right.index)
    .slice(0, limit)
    .map((entry) => entry.file);
  return { roots, truncated: true };
}

export function createWorkerRunner(workerUrl: URL): ContractRunner {
  // From source the worker is a .ts module; Node 22 runs one only with type stripping switched on, as Node 23.6+ does by default.
  const needsTypeStripping = workerUrl.pathname.endsWith(".ts") && !(process.features as { typescript?: unknown }).typescript;
  const worker = new Worker(workerUrl, {
    ...(needsTypeStripping ? { execArgv: [...process.execArgv, "--experimental-strip-types"] } : {}),
    resourceLimits: { maxOldGenerationSizeMb: 4096 },
  });
  let nextId = 0;
  const pending = new Map<number, { resolve(result: unknown): void; reject(error: Error): void }>();
  // Only unfinished work keeps the process alive, so a build that waits for it is not cut short.
  worker.unref();
  const settle = (id: number): void => {
    pending.delete(id);
    if (pending.size === 0) worker.unref();
  };
  const failAll = (error: Error): void => {
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  };
  worker.on("message", (message: ContractTaskResponse) => {
    const entry = pending.get(message.id);
    if (!entry) return;
    settle(message.id);
    if ("error" in message) entry.reject(new Error(message.error));
    else entry.resolve(message.result);
  });
  worker.on("error", (error) => failAll(error instanceof Error ? error : new Error(String(error))));
  worker.on("exit", (code) => failAll(new Error(`component contract worker exited with code ${code}`)));
  return {
    run(task, ...args) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        // SAFETY: the worker answers each id with the result of the task it was sent.
        pending.set(id, { resolve: resolve as (result: unknown) => void, reject });
        worker.ref();
        worker.postMessage({ id, task, args } satisfies ContractTaskRequest);
      });
    },
    dispose() {
      failAll(new Error("disposed"));
      void worker.terminate();
    },
  };
}
