import { isWrapperElement } from "../changes/wrapperIdentity.ts";

/**
 * A framework keeps calling its original parent about a child that a wrap, move or unwrap put elsewhere, and the
 * browser throws. While a parent misses children, its own methods answer as if nothing had moved.
 */

type ParentMethod = "removeChild" | "insertBefore" | "appendChild" | "replaceChild" | "moveBefore";
type NodeMethod = (this: Node, ...args: unknown[]) => unknown;

interface Home {
  parent: Node;
  displaced: Set<Node>;
  /** The children as the framework knows them, plus our wrappers. */
  order: Node[];
  previous: Map<ParentMethod, PropertyDescriptor | undefined>;
  installed: Map<ParentMethod, NodeMethod>;
}

const homes = new Map<Node, Home>();
/** Where we last put a displaced node. If it is no longer there, the page took it over. */
const placed = new WeakMap<Node, Node>();

function isOurWrapper(node: Node): node is HTMLElement {
  return node.nodeType === 1 && isWrapperElement(node as Element);
}

function isWhereWePutIt(node: Node): boolean {
  return node.parentNode !== null && placed.get(node) === node.parentNode;
}

function callOriginal(home: Home, name: ParentMethod, args: unknown[]): unknown {
  const own = home.previous.get(name);
  const method = (own
    ? own.get ? own.get.call(home.parent) : own.value
    : Reflect.get(Object.getPrototypeOf(home.parent) as object, name, home.parent)) as NodeMethod;
  return method.apply(home.parent, args);
}

function insertOriginal(parent: Node, node: Node, before: Node | null): void {
  const home = homes.get(parent);
  if (home) callOriginal(home, "insertBefore", [node, before]);
  else parent.insertBefore(node, before);
}

function removeOriginal(node: Node): void {
  const parent = node.parentNode;
  if (!parent) return;
  const home = homes.get(parent);
  if (home) callOriginal(home, "removeChild", [node]);
  else parent.removeChild(node);
}

function withInserted(order: readonly Node[], nodes: readonly Node[], before: Node | null): Node[] {
  const inserted = new Set(nodes);
  let start = before ? order.indexOf(before) : order.length;
  // The page can add children without telling us, so the anchor itself may be unknown.
  for (let next = before?.nextSibling ?? null; start < 0 && next; next = next.nextSibling) start = order.indexOf(next);
  if (start < 0) start = order.length;
  const rest = (node: Node) => !inserted.has(node);
  return [...order.slice(0, start).filter(rest), ...nodes, ...order.slice(start).filter(rest)];
}

/** The child of `home` to insert `nodes` before, so that undoing every edit leaves the framework's order. */
function anchorFor(home: Home, order: readonly Node[], nodes: readonly Node[], near?: Node): Node | null {
  const { parent, displaced } = home;
  const positions = new Map(order.map((node, index) => [node, index]));
  const position = positions.get(nodes.at(-1)!) ?? order.length;
  const settledPosition = (node: Node): number | undefined =>
    displaced.has(node) || nodes.includes(node) || isOurWrapper(node) ? undefined : positions.get(node);
  const fitsBeside = (sibling: Node): boolean => {
    if (sibling.parentNode !== parent || displaced.has(sibling)) return false;
    let previous = sibling.previousSibling;
    while (previous && settledPosition(previous) === undefined) previous = previous.previousSibling;
    let next = sibling.nextSibling;
    while (next && settledPosition(next) === undefined) next = next.nextSibling;
    return (!previous || settledPosition(previous)! < position) && (!next || settledPosition(next)! > position);
  };

  if (near && fitsBeside(near)) return near.nextSibling;
  for (const candidate of order.slice(position + 1)) {
    if (displaced.has(candidate)) {
      let top: Node | null = candidate.parentNode;
      while (top && top.parentNode !== parent) top = top.parentNode;
      if (top && isOurWrapper(top) && fitsBeside(top)) return top;
    } else if (candidate.parentNode === parent && settledPosition(candidate) !== undefined) {
      return candidate;
    }
  }
  return null;
}

function removeEmptyWrappers(from: Node | null): void {
  let node = from;
  while (node && isOurWrapper(node) && !node.hasChildNodes()) {
    const parent: Node | null = node.parentNode;
    removeWrapper(node);
    node = parent;
  }
}

function release(home: Home): void {
  homes.delete(home.parent);
  for (const [name, method] of home.installed) {
    if (Object.getOwnPropertyDescriptor(home.parent, name)?.value !== method) continue;
    const previous = home.previous.get(name);
    if (previous) Object.defineProperty(home.parent, name, previous);
    else Reflect.deleteProperty(home.parent, name);
  }
}

/** The framework placed or removed the node itself, so it is no longer ours to put back. */
function letGo(node: Node): void {
  placed.delete(node);
  for (const home of [...homes.values()]) {
    if (home.displaced.delete(node) && home.displaced.size === 0) release(home);
  }
}

function insertForFramework(home: Home, name: "insertBefore" | "appendChild" | "moveBefore", args: unknown[]): unknown {
  const node = args[0] as Node | null;
  const before = (args[1] ?? null) as Node | null;
  const nodes = node?.nodeType === 11 ? Array.from(node.childNodes) : node ? [node] : [];
  const origins = nodes.map((inserted) => inserted.parentNode);
  let order = home.order;
  let result: unknown;
  if (before && nodes.length > 0 && !nodes.includes(before) && home.displaced.has(before) && isWhereWePutIt(before)) {
    order = withInserted(order, nodes, before);
    result = callOriginal(home, name, [node, anchorFor(home, order, nodes), ...args.slice(2)]);
  } else {
    result = callOriginal(home, name, args);
    order = withInserted(order, nodes, before && nodes.includes(before) ? nodes.at(-1)!.nextSibling : before);
  }
  home.order = order;
  nodes.forEach((inserted, index) => {
    letGo(inserted);
    removeEmptyWrappers(origins[index]!);
  });
  return result;
}

function removeForFramework(home: Home, args: unknown[]): unknown {
  const child = args[0] as Node;
  const from = home.displaced.has(child) && isWhereWePutIt(child) ? child.parentNode : null;
  if (from && from !== home.parent) removeOriginal(child);
  else callOriginal(home, "removeChild", args);
  home.order = home.order.filter((node) => node !== child);
  letGo(child);
  removeEmptyWrappers(from);
  return child;
}

function replaceForFramework(home: Home, args: unknown[]): unknown {
  const [node, child] = args as [Node, Node];
  if (home.displaced.has(child) && isWhereWePutIt(child)) {
    if (node === child) return child;
    insertForFramework(home, "insertBefore", [node, child]);
    return removeForFramework(home, [child]);
  }
  const nodes = node?.nodeType === 11 ? Array.from(node.childNodes) : [node];
  const from = node?.parentNode ?? null;
  const result = callOriginal(home, "replaceChild", args);
  if (node !== child) {
    home.order = withInserted(home.order, nodes, child).filter((known) => known !== child);
    nodes.forEach(letGo);
    removeEmptyWrappers(from);
  }
  return result;
}

const handlers: Record<ParentMethod, (home: Home, args: unknown[]) => unknown> = {
  removeChild: removeForFramework,
  insertBefore: (home, args) => insertForFramework(home, "insertBefore", args),
  appendChild: (home, args) => insertForFramework(home, "appendChild", args),
  replaceChild: replaceForFramework,
  moveBefore: (home, args) => insertForFramework(home, "moveBefore", args),
};

function homeOf(parent: Node): Home {
  const existing = homes.get(parent);
  if (existing) return existing;
  const home: Home = { parent, displaced: new Set(), order: Array.from(parent.childNodes), previous: new Map(), installed: new Map() };
  homes.set(parent, home);
  for (const name of Object.keys(handlers) as ParentMethod[]) {
    if (!(name in parent)) continue;
    home.previous.set(name, Object.getOwnPropertyDescriptor(parent, name));
    const method: NodeMethod = function (...args) {
      // The page may have kept a reference to this method, or taken it to another node.
      return this === parent && homes.get(parent) === home
        ? handlers[name](home, args)
        : this === parent ? callOriginal(home, name, args) : (Reflect.get(Object.getPrototypeOf(this) as object, name, this) as NodeMethod).apply(this, args);
    };
    if (Reflect.defineProperty(parent, name, { value: method, configurable: true, enumerable: false, writable: true })) {
      home.installed.set(name, method);
    }
  }
  return home;
}

export function displaceChild(node: Node, parent: Node, before: Node | null): void {
  const from = node.parentNode;
  if (from) {
    const home = homeOf(from);
    if (!home.order.includes(node)) home.order = withInserted(home.order, [node], node.nextSibling);
    home.displaced.add(node);
  }
  insertOriginal(parent, node, before);
  placed.set(node, parent);
}

export function isDisplacedFrom(node: Node, parent: Node): boolean {
  return homes.get(parent)?.displaced.has(node) === true && isWhereWePutIt(node);
}

/** `near` is where to put the node back if the page's own changes leave several places that fit. */
export function putBackChild(node: Node, parent: Node, near?: Node): void {
  const home = homes.get(parent);
  if (!home?.displaced.has(node)) return;
  const ours = isWhereWePutIt(node) && !node.contains(parent);
  if (ours) {
    insertOriginal(parent, node, anchorFor(home, home.order, [node], near));
    placed.set(node, parent);
  }
  home.displaced.delete(node);
  if (home.displaced.size === 0) release(home);
}

export function wrapChildren(wrapper: HTMLElement, children: readonly HTMLElement[]): void {
  const first = children[0]!;
  const parent = first.parentNode!;
  const home = homeOf(parent);
  if (!home.order.includes(first)) home.order = withInserted(home.order, [first], first.nextSibling);
  home.order = withInserted(home.order, [wrapper], first);
  insertOriginal(parent, wrapper, first);
  for (const child of children) displaceChild(child, wrapper, null);
}

/** Moves app content out of the wrapper to just after it. */
export function spillFromWrapper(node: Node, wrapper: HTMLElement): void {
  const parent = wrapper.parentNode;
  if (!parent) return;
  insertOriginal(parent, node, wrapper.nextSibling);
  if (placed.has(node)) placed.set(node, parent);
}

export function removeWrapper(wrapper: HTMLElement): void {
  const home = wrapper.parentNode ? homes.get(wrapper.parentNode) : undefined;
  if (home) home.order = home.order.filter((node) => node !== wrapper);
  removeOriginal(wrapper);
}

export function releaseDisplacedChildren(doc: Document): void {
  for (const home of [...homes.values()]) {
    if (home.parent.ownerDocument === doc) release(home);
  }
}
