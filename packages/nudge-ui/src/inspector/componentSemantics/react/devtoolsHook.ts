import type { Fiber, FiberProps } from "./fibers.ts";
import { REACT_COMMITS } from "./rendererCaptureScript.ts";

/** The private seam React DevTools edits props through; read defensively because it is not public API. */
export interface ReactRendererInternals {
  /** An empty path replaces the whole props object, which is the only form used here. */
  overrideProps?: (fiber: Fiber, path: [], value: FiberProps) => void;
}

export interface FiberRoot {
  current?: Fiber | null;
}

const COMMITS: unique symbol = Symbol.for(REACT_COMMITS);

/** What the capture script keeps. */
interface ReactCommits {
  /** Each mounted root with the renderer that drew it; -1 for one that was found from an element. */
  readonly roots: Map<FiberRoot, number>;
  readonly listeners: Set<(root: FiberRoot) => void>;
  readonly count: number;
}

interface ReactDevtoolsHook {
  renderers?: Map<number, ReactRendererInternals>;
  [COMMITS]?: ReactCommits;
}

interface GlobalWithHook {
  __REACT_DEVTOOLS_GLOBAL_HOOK__?: ReactDevtoolsHook | null;
}

function hook(): ReactDevtoolsHook | null {
  // SAFETY: the global is absent or a hook object installed by React Refresh, React DevTools, or the capture script; members are checked before use.
  const value = (globalThis as typeof globalThis & GlobalWithHook).__REACT_DEVTOOLS_GLOBAL_HOOK__;
  return typeof value === "object" && value !== null ? value : null;
}

function reactCommits(): ReactCommits | null {
  return hook()?.[COMMITS] ?? null;
}

/** Edit a fiber only through its own renderer; an unknown owner resolves only when exactly one capable renderer exists. */
export function propEditingRenderer(root?: FiberRoot): ReactRendererInternals | null {
  const renderers = hook()?.renderers;
  if (!(renderers instanceof Map)) return null;
  const rendererId = root ? reactCommits()?.roots.get(root) : undefined;
  if (rendererId !== undefined && rendererId >= 0) {
    const owner = renderers.get(rendererId);
    return typeof owner?.overrideProps === "function" ? owner : null;
  }
  const capable = [...renderers.values()].filter((renderer) => typeof renderer?.overrideProps === "function");
  return capable.length === 1 ? capable[0]! : null;
}

/** Commits seen so far, or null for a root whose commits go unseen. */
export function commitCount(root: FiberRoot): number | null {
  const commits = reactCommits();
  return commits && (commits.roots.get(root) ?? -1) >= 0 ? commits.count : null;
}

export function trackedRoots(): FiberRoot[] {
  return [...(reactCommits()?.roots.keys() ?? [])];
}

export function rememberRoot(root: FiberRoot): void {
  const commits = reactCommits();
  if (commits && !commits.roots.has(root)) commits.roots.set(root, -1);
}

export function onCommit(listener: (root: FiberRoot) => void): () => void {
  const listeners = reactCommits()?.listeners;
  listeners?.add(listener);
  return () => void listeners?.delete(listener);
}
