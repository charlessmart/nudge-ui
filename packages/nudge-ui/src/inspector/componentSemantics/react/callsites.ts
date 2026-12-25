import type { ComponentInvocationMeta, ComponentRootInvocation } from "../types.ts";
import { DEFINITION_ATTRIBUTE, IDENTITY_ATTRIBUTES } from "../../../compiler/identityAttributes.ts";
import { propsWithChild } from "./boundaryChildren.ts";
import { boundaryAround, HOST_ROOT_TAG, hostOutputCount, isHostOutput, type Fiber, type FiberProps } from "./fibers.ts";
import {
  commitCount,
  onCommit,
  propEditingRenderer,
  rememberRoot,
  trackedRoots,
  type FiberRoot,
  type ReactRendererInternals,
} from "./devtoolsHook.ts";

// React keeps the marks of a component's tag in its props, whether or not the component forwards them to the DOM.

const MARK_PROPS: ReadonlySet<string> = new Set([...IDENTITY_ATTRIBUTES, DEFINITION_ATTRIBUTE]);
const NO_MARKS: readonly string[] = [];
const callsites = new Map<string, ComponentInvocationMeta>();
let overridesByCallsite: ReadonlyMap<string, FiberProps> = new Map();

export interface Invocation {
  meta: ComponentInvocationMeta;
  fiber: Fiber;
}

export interface MountedCallsite {
  meta: ComponentInvocationMeta;
  fibers: Fiber[];
}

export function registerReactCallsites(metas: readonly ComponentInvocationMeta[]): void {
  for (const meta of metas) callsites.set(meta.callsiteId, meta);
  registrations += 1;
}

export function invocationProps(fiber: Fiber): FiberProps {
  const props: Record<keyof FiberProps, FiberProps[string]> = {};
  for (const [name, value] of Object.entries(fiber.memoizedProps ?? {})) {
    if (!MARK_PROPS.has(name)) props[name] = value;
  }
  return props;
}

/** A tag that spreads props has two marks. The definition mark is its own, as `data-src` may be part of the spread. */
function marksOf(props: FiberProps | null | undefined): readonly string[] {
  const definition = props?.[DEFINITION_ATTRIBUTE];
  const source = props?.["data-src"];
  if (typeof source !== "string") return typeof definition === "string" ? [definition] : NO_MARKS;
  return typeof definition === "string" ? [definition, source] : [source];
}

/**
 * Components pass their marks on along with their other props. So a component with a mark of one around it, listed in
 * `above`, is a layer of that same invocation when there is no element in between. When there is, it is one only if the
 * component that made it has the mark, and not when a component made another of its own kind.
 */
function ownCallsite(fiber: Fiber, marks: readonly string[], above: readonly string[]): ComponentInvocationMeta | null {
  // SAFETY: the record of a server component has none of these fields, so it reads as a component without marks.
  const maker = fiber._debugOwner as Fiber | null | undefined;
  const passedOn = maker && maker.type !== fiber.type ? marksOf(maker.memoizedProps) : NO_MARKS;
  for (const mark of marks) {
    if (above.includes(mark) || passedOn.includes(mark)) continue;
    const meta = callsites.get(mark);
    if (meta) return meta;
  }
  return null;
}

/** The invocations among `components`, which lead from an element up to the root. Nearest first. */
function invocationsAmong(components: readonly Fiber[]): Invocation[] {
  const found: Invocation[] = [];
  let above = NO_MARKS;
  for (let index = components.length - 1; index >= 0; index -= 1) {
    const fiber = components[index]!;
    if (isHostOutput(fiber)) {
      above = NO_MARKS;
      continue;
    }
    const marks = marksOf(fiber.memoizedProps);
    if (marks.length === 0) continue;
    const meta = ownCallsite(fiber, marks, above);
    if (meta) found.unshift({ meta, fiber });
    above = [...above, ...marks];
  }
  return found;
}

interface TreePosition {
  root: FiberRoot | null;
  onCurrentTree: boolean;
}

function resolveRoot(host: Fiber): TreePosition {
  let top: Fiber = host;
  while (top.return) top = top.return;
  if (top.tag !== HOST_ROOT_TAG) return { root: null, onCurrentTree: true };
  // SAFETY: a HostRoot fiber's stateNode is its FiberRoot; it is checked to be an object below.
  const root = top.stateNode as FiberRoot | null | undefined;
  if (!root || typeof root !== "object") return { root: null, onCurrentTree: true };
  rememberRoot(root);
  return { root, onCurrentTree: root.current === top };
}

function componentsAbove(host: Fiber): Fiber[] {
  const above: Fiber[] = [];
  for (let fiber = host.return ?? null; fiber; fiber = fiber.return ?? null) above.push(fiber);
  return above;
}

/** Nearest first. Of a component that renders itself, only the nearest use is listed. */
export function invocationsAbove(host: Fiber): { invocations: Invocation[]; root: FiberRoot | null } {
  const { root, onCurrentTree } = resolveRoot(host);
  const nearest = new Map<string, Invocation>();
  for (const { meta, fiber } of invocationsAmong(componentsAbove(host))) {
    if (nearest.has(meta.callsiteId)) continue;
    nearest.set(meta.callsiteId, { meta, fiber: onCurrentTree ? fiber : fiber.alternate ?? fiber });
  }
  return { invocations: [...nearest.values()], root };
}

/** The invocations that draw the element and nothing else, nearest first. */
export function rootInvocations(host: Fiber): ComponentRootInvocation[] {
  const above = componentsAbove(host);
  const element = above.findIndex(isHostOutput);
  const invocations = invocationsAmong(element === -1 ? above : above.slice(0, element));
  const shared = invocations.findIndex(({ fiber }) => hostOutputCount(fiber) !== 1);
  return (shared === -1 ? invocations : invocations.slice(0, shared))
    .map(({ meta: { callsiteId, componentName } }) => ({ callsiteId, componentName }));
}

// A mounted tree only changes at a commit, so one walk per root serves every inspection until the next. A root whose commits go unseen is walked every time.
let registrations = 0;
const walkedRoots = new WeakMap<FiberRoot, { version: string; mounted: ReadonlyMap<string, MountedCallsite> }>();

export function mountedCallsites(root: FiberRoot): ReadonlyMap<string, MountedCallsite> {
  const commits = commitCount(root);
  const version = commits === null ? null : `${commits}:${registrations}`;
  const kept = walkedRoots.get(root);
  if (version !== null && kept?.version === version) return kept.mounted;
  const mounted = walkRoot(root);
  if (version !== null) walkedRoots.set(root, { version, mounted });
  return mounted;
}

function walkRoot(root: FiberRoot): Map<string, MountedCallsite> {
  const mounted = new Map<string, MountedCallsite>();
  const stack: Array<readonly [Fiber, readonly string[]]> = root.current ? [[root.current, NO_MARKS]] : [];
  while (stack.length > 0) {
    const [fiber, above] = stack.pop()!;
    let below = NO_MARKS;
    if (!isHostOutput(fiber)) {
      const marks = marksOf(fiber.memoizedProps);
      const meta = marks.length === 0 ? null : ownCallsite(fiber, marks, above);
      if (meta) {
        const known = mounted.get(meta.callsiteId);
        if (known) known.fibers.push(fiber);
        else mounted.set(meta.callsiteId, { meta, fibers: [fiber] });
      }
      below = marks.length === 0 ? above : [...above, ...marks];
    }
    for (let child = fiber.child ?? null; child; child = child.sibling ?? null) stack.push([child, below]);
  }
  return mounted;
}

export function callsiteMultiplicity(callsiteId: string, root: FiberRoot | null = null): number | null {
  if (!callsites.has(callsiteId)) return null;
  let count = 0;
  for (const mounted of new Set(root ? [...trackedRoots(), root] : trackedRoots())) {
    count += mountedCallsites(mounted).get(callsiteId)?.fibers.length ?? 0;
  }
  return count > 0 ? count : null;
}

export function canPreviewLive(root: FiberRoot | null): boolean {
  return propEditingRenderer(root ?? undefined) !== null;
}

interface AuthoredValue {
  present: boolean;
  value: unknown;
  applied: unknown;
  /** How many times in a row React rendered without the override. */
  misses: number;
}

/** A parent that renders causes one miss. An override that keeps missing never holds, and retrying it would not end. */
const MAX_MISSES = 5;

/** Authored value before override; a rendered value that is not the last override came from a parent render. */
const authoredValues = new WeakMap<Fiber, Map<string, AuthoredValue>>();

function authoredFor(fiber: Fiber): Map<string, AuthoredValue> {
  const existing = authoredValues.get(fiber) ?? (fiber.alternate ? authoredValues.get(fiber.alternate) : undefined);
  const record = existing ?? new Map<string, AuthoredValue>();
  authoredValues.set(fiber, record);
  if (fiber.alternate) authoredValues.set(fiber.alternate, record);
  return record;
}

/** React's override starts from the last rendered props, so two calls before a render would lose the first. */
function editInvocation(
  renderer: ReactRendererInternals,
  fiber: Fiber,
  overrides: FiberProps | undefined,
  restoring: ReadonlySet<string> | undefined,
): void {
  const rendered = fiber.memoizedProps ?? {};
  const next = { ...rendered };
  const authored = authoredFor(fiber);
  let changed = false;
  for (const prop of restoring ?? []) {
    const original = authored.get(prop);
    if (!original) continue;
    authored.delete(prop);
    if (original.present) next[prop] = original.value;
    else delete next[prop];
    changed = true;
  }
  for (const [prop, value] of Object.entries(overrides ?? {})) {
    const record = authored.get(prop);
    if (Object.is(rendered[prop], value)) {
      if (record) record.misses = 0;
      continue;
    }
    if (record && Object.is(rendered[prop], record.applied)) {
      record.applied = value;
      record.misses = 0;
    } else {
      const misses = record && Object.is(record.applied, value) ? record.misses + 1 : 0;
      authored.set(prop, { present: Object.hasOwn(rendered, prop), value: rendered[prop], applied: value, misses });
      if (misses > MAX_MISSES) continue;
    }
    next[prop] = value;
    changed = true;
  }
  if (changed) renderProps(renderer, fiber, next);
}

/** A boundary hands its direct children the props of their elements whenever anything in it renders, so there the edit is made. */
function renderProps(renderer: ReactRendererInternals, fiber: Fiber, props: FiberProps): void {
  const boundary = boundaryAround(fiber);
  const boundaryProps = boundary && propsWithChild(boundary, fiber, props);
  if (boundary && boundaryProps) renderer.overrideProps?.(boundary, [], boundaryProps);
  else renderer.overrideProps?.(fiber, [], props);
}

function applyOverrides(restoring: ReadonlyMap<string, ReadonlySet<string>> = new Map()): void {
  if (overridesByCallsite.size === 0 && restoring.size === 0) return;
  const callsiteIds = new Set([...overridesByCallsite.keys(), ...restoring.keys()]);
  for (const root of trackedRoots()) {
    const renderer = propEditingRenderer(root);
    if (!renderer?.overrideProps) continue;
    const mounted = mountedCallsites(root);
    for (const callsiteId of callsiteIds) {
      for (const fiber of mounted.get(callsiteId)?.fibers ?? []) {
        editInvocation(renderer, fiber, overridesByCallsite.get(callsiteId), restoring.get(callsiteId));
      }
    }
  }
}

/** The overrides of code that has not loaded yet are kept too, and apply once its components mount. */
export function replaceCallsiteOverrides(next: ReadonlyMap<string, FiberProps>): void {
  const restoring = new Map<string, Set<string>>();
  for (const [callsiteId, props] of overridesByCallsite) {
    const following = next.get(callsiteId);
    const dropped = Object.keys(props).filter((prop) => !following || !Object.hasOwn(following, prop));
    if (dropped.length > 0) restoring.set(callsiteId, new Set(dropped));
  }
  overridesByCallsite = next;
  applyOverrides(restoring);
}

/** A parent that renders hands its components their authored props again, so overrides follow every commit. */
export function keepOverridesApplied(): () => void {
  let queued = false;
  return onCommit(() => {
    if (overridesByCallsite.size === 0 || queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      // Values that are in place are skipped, and so are those that never hold, so this ends.
      applyOverrides();
    });
  });
}
