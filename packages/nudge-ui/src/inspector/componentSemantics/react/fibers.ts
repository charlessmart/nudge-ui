// React's private fiber shape: not a public API, so every read tolerates a missing or differently shaped value.
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type
export type FiberProps = Readonly<Record<string, unknown>>;

export interface Fiber {
  type?: unknown;
  tag?: number;
  memoizedProps?: FiberProps | null;
  /** What the next render starts from: the rendered props, or an edit React has not rendered yet. */
  pendingProps?: FiberProps | null;
  index?: number;
  return?: Fiber | null;
  child?: Fiber | null;
  sibling?: Fiber | null;
  alternate?: Fiber | null;
  stateNode?: unknown;
  /** The component whose code made this one, in development only. For a server component it is a plain record. */
  _debugOwner?: object | null;
}

const HOST_PORTAL_TAG = 4;
const HOST_TEXT_TAG = 6;
const OFFSCREEN_TAG = 22;
export const HOST_ROOT_TAG = 3;

type ReactOwnedNode = Element & { [key: `__react${string}`]: Fiber | undefined };

export function findFiber(element: Element): Fiber | null {
  for (const key of Object.keys(element)) {
    if (key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$")) {
      // SAFETY: React DOM stores the node's fiber under this generated key; every field is read defensively.
      return (element as ReactOwnedNode)[key as `__react${string}`] ?? null;
    }
  }
  return null;
}

export function isHostOutput(fiber: Fiber): boolean {
  return typeof fiber.type === "string" || fiber.tag === HOST_TEXT_TAG || fiber.tag === HOST_PORTAL_TAG;
}

/** The Suspense or Activity boundary that has this fiber as a direct child. React keeps a fiber of its own between them. */
export function boundaryAround(fiber: Fiber): Fiber | null {
  return fiber.return?.tag === OFFSCREEN_TAG ? fiber.return.return ?? null : null;
}

export function hostOutputCount(fiber: Fiber): number {
  let count = 0;
  const visit = (parent: Fiber): void => {
    for (let child = parent.child ?? null; child && count < 2; child = child.sibling ?? null) {
      if (isHostOutput(child)) count += 1;
      else visit(child);
    }
  };
  visit(fiber);
  return count;
}

interface NamedComponentType {
  displayName?: unknown;
  name?: unknown;
  render?: NamedComponentType | null;
  type?: NamedComponentType | null;
}

function readName(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** forwardRef keeps its render function under `render` and memo its component under `type`. */
function componentTypeName(fiber: Fiber): { name: string; explicit: boolean } | null {
  const { type } = fiber;
  if (!type || (typeof type !== "function" && typeof type !== "object")) return null;
  // SAFETY: functions and objects both carry properties, every field is optional and read as unknown, and readName checks each value; `render` and `type` hold component types (a forwardRef render is a function) or nothing.
  const named = type as NamedComponentType;
  const explicit = readName(named.displayName) ?? readName(named.render?.displayName) ?? readName(named.type?.displayName);
  if (explicit) return { name: explicit, explicit: true };
  const inferred = readName(named.name) ?? readName(named.render?.name) ?? readName(named.type?.name);
  // Lowercase names are minified or anonymous, so they would not help anyone recognise the component.
  return inferred && /^[A-Z]/.test(inferred) ? { name: inferred, explicit: false } : null;
}

/** Outermost explicit displayName, else the nearest capitalised name. */
export function hostComponentName(element: Element): string | null {
  const host = findFiber(element);
  let nearest: string | null = null;
  let outermostExplicit: string | null = null;
  for (let fiber = host?.return ?? null; fiber && !isHostOutput(fiber) && fiber.tag !== HOST_ROOT_TAG; fiber = fiber.return ?? null) {
    const component = componentTypeName(fiber);
    if (!component) continue;
    nearest ??= component.name;
    if (component.explicit) outermostExplicit = component.name;
  }
  return outermostExplicit ?? nearest;
}
