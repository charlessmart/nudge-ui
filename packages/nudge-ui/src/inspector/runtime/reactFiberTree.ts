import { findFiber, HOST_ROOT_TAG, type Fiber, type FiberProps } from "../componentSemantics/react/fibers.ts";

export interface DebugSource {
  readonly fileName?: unknown;
  readonly lineNumber?: unknown;
  readonly columnNumber?: unknown;
}

/** A React Server Component: it has no fiber, only this record sent along with its output. */
export interface ServerComponentInfo {
  readonly name?: unknown;
  readonly env?: unknown;
  readonly owner?: ComponentNode | null;
  readonly debugStack?: unknown;
  readonly stack?: unknown;
}

export interface ReactFiber extends Fiber {
  key?: string | null;
  index?: number;
  return?: ReactFiber | null;
  child?: ReactFiber | null;
  sibling?: ReactFiber | null;
  alternate?: ReactFiber | null;
  _debugOwner?: ComponentNode | null;
  _debugStack?: unknown;
  _debugSource?: DebugSource | null;
  _debugInfo?: unknown;
}

export type ComponentNode = ReactFiber | ServerComponentInfo;

/** What was learned about a page's fibers. It speeds up a series of lookups, but only until the page renders again. */
export type FiberLookups = Map<ReactFiber, ReactFiber>;

export interface ReactElementRecord {
  readonly type?: unknown;
  readonly props?: unknown;
  readonly _owner?: ComponentNode | null;
  readonly _debugStack?: unknown;
  readonly _source?: DebugSource | null;
}

type ComponentFunction = ((...args: never[]) => unknown) & { readonly displayName?: unknown };

interface WrappedType {
  readonly displayName?: unknown;
  readonly render?: unknown;
  readonly type?: unknown;
}

const FRAGMENT_TAG = 7;

export function reactFiber(element: Element): ReactFiber | null {
  // SAFETY: the same private shape as Fiber with more optional fields, each read defensively.
  return findFiber(element) as ReactFiber | null;
}

export function isFiber(node: ComponentNode): node is ReactFiber {
  return "tag" in node;
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

/**
 * React keeps two versions of a fiber, and a DOM node may point at the outdated one. The current one is
 * whichever is still in its current parent's list of children. `known` saves work between calls made in one go.
 */
export function currentFiber(fiber: ReactFiber, known: Map<ReactFiber, ReactFiber> = new Map()): ReactFiber {
  const below: ReactFiber[] = [];
  let top = fiber;
  let current: ReactFiber | undefined;
  while (!(current = known.get(top))) {
    if (top.tag === HOST_ROOT_TAG) {
      // SAFETY: a root fiber's stateNode is the FiberRoot, whose `current` is the committed tree.
      current = (top.stateNode as { current?: ReactFiber } | null | undefined)?.current ?? top;
      break;
    }
    if (!top.alternate || !top.return) {
      current = top;
      break;
    }
    below.push(top);
    top = top.return;
  }
  known.set(top, current);
  for (let step = below.pop(); step; step = below.pop()) {
    let child: ReactFiber | null = current.child ?? null;
    while (child && child !== step && child !== step.alternate) child = child.sibling ?? null;
    current = child ?? step;
    known.set(step, current);
  }
  return current;
}

/** The function behind a component type, inside any memo and forwardRef. */
export function componentFunction(type: unknown): ComponentFunction | null {
  let inner = type;
  for (let depth = 0; depth < 8; depth++) {
    // SAFETY: only read for its name and source text, never called.
    if (typeof inner === "function") return inner as ComponentFunction;
    if (!isObject(inner)) return null;
    // SAFETY: memo and forwardRef objects; any other object gives undefined for both.
    const { render, type: wrapped } = inner as WrappedType;
    inner = render ?? wrapped;
  }
  return null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function explicitName(type: unknown): string | null {
  let inner = type;
  for (let depth = 0; depth < 8 && (typeof inner === "function" || isObject(inner)); depth++) {
    // SAFETY: functions and objects both carry properties, and each one is checked where it is used.
    const wrapped = inner as WrappedType;
    const name = text(wrapped.displayName);
    if (name) return name;
    inner = typeof inner === "function" ? null : wrapped.render ?? wrapped.type;
  }
  return null;
}

/** Production builds shorten function names to a letter or two, which would only mislead. */
function looksShortened(name: string): boolean {
  return !/^[A-Z]/.test(name) || name.length < 3;
}

export function componentName(node: ComponentNode): string | null {
  if (!isFiber(node)) return text(node.name);
  const explicit = explicitName(node.type);
  if (explicit) return explicit;
  const inferred = text(componentFunction(node.type)?.name);
  return inferred && (!looksShortened(inferred) || "_debugOwner" in node) ? inferred : null;
}

const hashes = new WeakMap<ComponentFunction, string>();

export function componentHash(component: ComponentFunction): string {
  const known = hashes.get(component);
  if (known) return known;
  const source = Function.prototype.toString.call(component);
  let hash = 5381;
  for (let index = 0; index < source.length; index++) hash = (Math.imul(hash, 33) + source.charCodeAt(index)) | 0;
  const result = (hash >>> 0).toString(36);
  hashes.set(component, result);
  return result;
}

export function parentFiber(fiber: ReactFiber, known: Map<ReactFiber, ReactFiber>): ReactFiber | null {
  return fiber.return ? currentFiber(fiber.return, known) : null;
}

/** Fragments, lists and providers draw nothing, but without their positions two different children could look the same. */
export function isComponentOrHost(fiber: ReactFiber): boolean {
  return typeof fiber.type === "string" || fiber.tag === HOST_ROOT_TAG || componentFunction(fiber.type) !== null;
}

function placeOf({ key, index }: ReactFiber): string {
  return key == null ? String(index ?? 0) : "key";
}

/**
 * Position among siblings, counted from the nearest element or component above: "2", or "1.2" inside a fragment.
 * Items with a key move about in their list and all come from the same code, so for those it is "key".
 */
export function slotOf(fiber: ReactFiber, known: Map<ReactFiber, ReactFiber>): string {
  let slot = placeOf(fiber);
  for (let parent = parentFiber(fiber, known); parent && !isComponentOrHost(parent); parent = parentFiber(parent, known)) {
    slot = `${placeOf(parent)}.${slot}`;
  }
  return slot;
}

function draws(fiber: ReactFiber, component: ComponentNode): boolean {
  if (fiber === component || fiber.alternate === component) return true;
  return !isFiber(component) && Array.isArray(fiber._debugInfo) && fiber._debugInfo.includes(component);
}

/**
 * Host elements from a component's output down to `host`, each with its position. Components and lists on the way count
 * for the position, because a component that uses another one twice draws the same elements twice.
 */
export function hostPath(host: ReactFiber, component: ComponentNode | null, known: Map<ReactFiber, ReactFiber>): string {
  const segments: string[] = [];
  let tag = "";
  let places: string[] = [];
  const finish = (): void => {
    while (places.at(-1) === "0") places.pop();
    if (tag) segments.unshift(`${tag}:${places.join(".") || "0"}`);
  };
  for (let fiber: ReactFiber | null = host; fiber; fiber = parentFiber(fiber, known)) {
    const isHost = typeof fiber.type === "string";
    if (isHost) {
      finish();
      tag = String(fiber.type);
      places = [];
    }
    const isStart = component ? draws(fiber, component) : componentFunction(fiber.type) !== null;
    // The output of a server component starts with a host element that says so itself.
    if (isHost || !isStart) places.unshift(placeOf(fiber));
    if (isStart) break;
  }
  finish();
  return segments.join(">");
}

/** Where a component's code puts `fiber`, the same for every instance of the component and every item of a keyed list. */
export function placeInComponent(fiber: ReactFiber, component: ReactFiber, known: Map<ReactFiber, ReactFiber>): string | null {
  const segments: string[] = [];
  for (let current: ReactFiber | null = fiber; current; current = parentFiber(current, known)) {
    if (current === component || current.alternate === component) return segments.join(">");
    const type = typeof current.type === "string" ? current.type : "";
    segments.push(`${type}:${placeOf(current)}`);
  }
  return null;
}

function elementRecord(value: unknown): ReactElementRecord | null {
  if (!isObject(value)) return null;
  if ("props" in value) return value;
  // SAFETY: server output arrives wrapped in a lazy reference whose settled payload holds the element.
  const payload = (value as { _payload?: { status?: unknown; value?: unknown } | null })._payload;
  return payload?.status === "fulfilled" && isObject(payload.value) && "props" in payload.value ? payload.value : null;
}

/**
 * The element a fiber was last rendered from, when the parent still holds it. React 19 leaves a fiber's own
 * `_debugStack` at its first render, so after a hot update or a changed condition only the element is right.
 */
export function renderedElement(fiber: ReactFiber, known: Map<ReactFiber, ReactFiber>): ReactElementRecord | null {
  const parent = parentFiber(fiber, known);
  if (!parent?.memoizedProps || !fiber.memoizedProps) return null;
  const props: FiberProps = parent.memoizedProps;
  let children: unknown = parent.tag === FRAGMENT_TAG ? props : props.children;
  for (let depth = 0; depth < 2; depth++) {
    const child = elementRecord(Array.isArray(children) ? children[fiber.index ?? 0] : children);
    if (!child) return null;
    if (child.props === fiber.memoizedProps) return child;
    // React draws an unkeyed fragment's children directly, without a fiber for the fragment.
    // SAFETY: an object, and `children` is read as unknown.
    children = isObject(child.props) ? (child.props as FiberProps).children : null;
  }
  return null;
}
