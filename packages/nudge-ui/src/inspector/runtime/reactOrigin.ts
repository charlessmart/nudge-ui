import {
  componentFunction,
  componentName,
  currentFiber,
  hostPath,
  isFiber,
  parentFiber,
  placeInComponent,
  reactFiber,
  renderedElement,
  type ComponentNode,
  type DebugSource,
  type FiberLookups,
  type ReactFiber,
} from "./reactFiberTree.ts";
import { stackFrames, type ElementStack } from "./reactStackFrames.ts";
import { createServedSources, isHotNextModule, type ServedSources, type SourcePlace } from "./servedSource.ts";

/** Line and column count from 1. */
export interface SourcePosition {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export interface ElementOrigin {
  /** A place in the user's own files. */
  readonly position: SourcePosition;
  /** The component whose code is at that position, for example "OrderCard". */
  readonly component: string | null;
  /** Null when the JSX at `position` is this element itself. Otherwise the element is drawn inside a package component used at `position`. */
  readonly inside: { readonly component: string; readonly path: string } | null;
  /** The whole file that `position` is in, when the server gave it. Another version of the file is another list. */
  readonly lines: readonly string[] | null;
}

export interface OriginReader {
  /** What is known right now: an origin, null (there is none), or undefined (still being resolved). */
  peek(element: Element, known?: FiberLookups): ElementOrigin | null | undefined;
  resolve(element: Element): Promise<ElementOrigin | null>;
  /** Reports the elements that may have another origin since React last rendered, before the page paints. */
  watch?(changed: (elements: ReadonlySet<Element>) => void): () => void;
}

const MAX_OWNERS = 60;
const SLICE_MS = 4;
const CREATES_ELEMENTS = /^(?:_?jsxs?(?:DEV)?|createElement|cloneElement|h)$/;

/** How one element, or one component instance, came to be. */
interface Creation {
  readonly stack: ElementStack;
  readonly source: DebugSource | null;
  readonly owner: ComponentNode | null;
  /** React may have kept this from an earlier render. */
  readonly outdated: boolean;
}

interface AuthoredPlace {
  readonly place: SourcePlace;
  /** The package function between the user's code and React, as in `{renderIcon()}`. */
  readonly helper: string | null;
  /** The function that rendered was a package's, which called back into the user's code. */
  readonly calledBack: boolean;
}

function creationOf(node: ComponentNode, known: FiberLookups): Creation {
  if (!isFiber(node)) {
    return { stack: stackFrames(node.debugStack ?? node.stack), source: null, owner: node.owner ?? null, outdated: false };
  }
  const fiber = currentFiber(node, known);
  const element = renderedElement(fiber, known);
  return {
    stack: stackFrames(element?._debugStack ?? fiber._debugStack),
    source: element?._source ?? fiber._debugSource ?? null,
    owner: (element ? element._owner : undefined) ?? fiber._debugOwner ?? null,
    outdated: element === null && Boolean(fiber.alternate) && !fiber._debugSource,
  };
}

/** Something that is replaced when the component's code is, by a hot update or a new server response. */
function codeWitness(owner: ComponentNode | null): object | null {
  if (!owner) return null;
  return isFiber(owner) ? componentFunction(owner.type) : owner;
}

function authoredPlace(creation: Creation, sources: ServedSources): AuthoredPlace | "package" | null | Promise<void> {
  const witness = codeWitness(creation.owner);
  if (creation.source) {
    const place = sources.locateSource(creation.source, witness);
    return place === null || place === "package" || place instanceof Promise ? place : { place, helper: null, calledBack: false };
  }
  if (!creation.stack) return null;
  let helper: string | null = null;
  for (const [index, frame] of creation.stack.entries()) {
    const found = sources.locateFrame(frame, witness);
    if (found === null || found instanceof Promise) return found;
    if (found === "package") {
      helper = frame.name || helper;
      continue;
    }
    const place = creation.outdated ? sources.followEdits(found, witness) : found;
    if (place === null || place === "package" || place instanceof Promise) return place;
    const last = creation.stack[creation.stack.length - 1]!;
    const renderer = index === creation.stack.length - 1 ? place : sources.locateFrame(last, witness);
    if (renderer instanceof Promise) return renderer;
    return { place, helper, calledBack: renderer === "package" };
  }
  return "package";
}

/**
 * What was learned per component function, for the elements React kept no trace of: another instance of the
 * same component that does have one was written at the same place.
 */
interface KnownPlaces {
  add(node: ReactFiber, owner: ReactFiber, place: AuthoredPlace | "package", known: FiberLookups): void;
  find(node: ReactFiber, owner: ReactFiber, known: FiberLookups): AuthoredPlace | "package" | "ambiguous" | undefined;
}

function createKnownPlaces(): KnownPlaces {
  const places = new WeakMap<object, Map<string, AuthoredPlace | "package" | "ambiguous">>();
  return {
    add(node, owner, place, known) {
      const component = componentFunction(owner.type);
      const at = component && placeInComponent(node, owner, known);
      if (!at) return;
      let inComponent = places.get(component);
      if (!inComponent) places.set(component, inComponent = new Map());
      const before = inComponent.get(at);
      inComponent.set(at, before === undefined || samePlace(before, place) ? place : "ambiguous");
    },
    find(node, owner, known) {
      const component = componentFunction(owner.type);
      const at = component && placeInComponent(node, owner, known);
      return at ? places.get(component)?.get(at) : undefined;
    },
  };
}

function samePlace(one: AuthoredPlace | "package" | "ambiguous", other: AuthoredPlace | "package"): boolean {
  if (typeof one === "string" || typeof other === "string") return one === other;
  return one.place.line === other.place.line
    && one.place.column === other.place.column
    && one.place.file.path === other.place.file.path;
}

function tagAt(place: SourcePlace): string | null {
  return /^<([\w.$:-]*)/.exec(place.lines?.[place.line - 1]?.slice(place.column) ?? "")?.[1] ?? null;
}

/** Whether the tag written at `place` cannot be the one that drew `fiber`. */
function contradicts(place: SourcePlace, fiber: ReactFiber, outdated: boolean): boolean {
  const tag = tagAt(place);
  if (tag === null) return false;
  if (typeof fiber.type === "string" && /^[a-z][\w-]*$/.test(tag) && tag !== fiber.type) return true;
  if (!outdated || !place.lines) return false;
  const text = place.lines.slice(place.line - 1, place.line + 20).join("\n").slice(place.column + tag.length + 1);
  const authored = /^(?:\s+[\w-]+="[^"]*")*/.exec(text)?.[0] ?? "";
  if (/^[^<>]*\{\s*\.\.\./.test(text.slice(authored.length))) return false;
  for (const [, name, value] of authored.matchAll(/([\w-]+)="([^"&]*)"/g)) {
    if (name === "key" || name === "ref") continue;
    const actual = fiber.memoizedProps?.[name!];
    if (typeof actual !== "string" || !actual.includes(value!)) return true;
  }
  return false;
}

/** The component whose code holds the JSX: normally the owner, but past any package component that called back into user code. */
function writtenIn(creation: Creation, calledBack: boolean, sources: ServedSources, known: FiberLookups): string | null | Promise<void> {
  let { owner } = creation;
  let inPackage = calledBack;
  for (let step = 0; owner && inPackage && step < MAX_OWNERS; step++) {
    const above = creationOf(owner, known);
    const renderer = above.stack?.at(-1);
    const found = renderer ? sources.locateFrame(renderer, codeWitness(above.owner)) : null;
    if (found instanceof Promise) return found;
    owner = above.owner;
    inPackage = found === "package";
  }
  return owner ? componentName(owner) : null;
}

/** Next's server components mention the project folder in their traces, and the layout is above every element. */
function learnFromServerComponents(fiber: ReactFiber, sources: ServedSources, known: FiberLookups): void {
  for (let above: ReactFiber | null = fiber; above && !sources.knowsProjectRoot(); above = parentFiber(above, known)) {
    if (!Array.isArray(above._debugInfo)) continue;
    const records: readonly unknown[] = above._debugInfo;
    for (const info of records) {
      if (typeof info !== "object" || info === null || !("name" in info)) continue;
      // SAFETY: both fields are read as unknown and parsed by stackFrames.
      const { stack, debugStack } = info as { stack?: unknown; debugStack?: unknown };
      for (const frame of [...(stackFrames(stack) ?? []), ...(stackFrames(debugStack) ?? [])]) sources.learnProjectRoot(frame.url);
    }
  }
}

function originOf(
  host: ReactFiber,
  sources: ServedSources,
  places: KnownPlaces,
  known: FiberLookups,
): ElementOrigin | null | "untraced" | Promise<void> {
  let node: ComponentNode | null = host;
  for (let step = 0; node && step < MAX_OWNERS; step++) {
    const creation = creationOf(node, known);
    const owner = isFiber(node) && creation.owner && isFiber(creation.owner) ? creation.owner : null;
    const untraced = creation.stack === null;
    if (!sources.knowsProjectRoot() && creation.stack?.some(({ url }) => isHotNextModule(url))) learnFromServerComponents(host, sources, known);
    const authored = untraced && owner && isFiber(node)
      ? places.find(currentFiber(node, known), owner, known)
      : authoredPlace(creation, sources);
    if (authored === undefined) return "untraced";
    if (authored === null || authored === "ambiguous" || authored instanceof Promise) return authored === "ambiguous" ? null : authored;
    if (owner && isFiber(node) && !untraced && !creation.outdated) places.add(currentFiber(node, known), owner, authored, known);
    if (authored === "package") {
      node = creation.owner;
      continue;
    }
    const { place, helper } = authored;
    if (isFiber(node) && !helper && contradicts(place, currentFiber(node, known), creation.outdated || untraced)) return null;
    const component = writtenIn(creation, authored.calledBack, sources, known);
    if (component instanceof Promise) return component;
    if (place.file.absolute && !sources.knowsProjectRoot()) learnFromServerComponents(host, sources, known);
    const file = sources.projectPath(place.file);
    if (file instanceof Promise) return file;
    // The position is the tag's name, one past the bracket that maps and React 18 point at.
    const atBracket = place.lines ? tagAt(place) !== null : creation.source !== null || /\.[jt]sx$/.test(file);
    const position = { file, line: place.line, column: place.column + (atBracket ? 2 : 1) };
    const { lines } = place;
    if (node !== host) {
      return { position, component, inside: { component: componentName(node) ?? "Anonymous", path: hostPath(host, node, known) }, lines };
    }
    const byHelper = helper !== null && !CREATES_ELEMENTS.test(helper) && tagAt(place) === null;
    return { position, component, inside: byHelper ? { component: helper, path: hostPath(host, creation.owner, known) } : null, lines };
  }
  return null;
}

/** Everything whose change means an element may come from somewhere else now. */
type Evidence = readonly unknown[];

function evidenceOf(fiber: ReactFiber): Evidence {
  const { alternate } = fiber;
  return [
    fiber, fiber.memoizedProps, fiber._debugStack, fiber._debugSource,
    alternate, alternate?.memoizedProps, alternate?._debugStack, alternate?._debugSource,
  ];
}

interface Resolved {
  readonly evidence: Evidence;
  readonly origin: ElementOrigin | null;
}

function yieldToPage(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

export interface OriginReaderOptions {
  readonly fetchText?: (url: string) => Promise<string>;
}

export function createOriginReader(options: OriginReaderOptions = {}): OriginReader {
  const sources = createServedSources(options.fetchText);
  const resolved = new WeakMap<Element, Resolved>();
  const waiting = new Map<Element, { readonly promise: Promise<ElementOrigin | null>; readonly settle: (origin: ElementOrigin | null) => void }>();
  const places = createKnownPlaces();
  const queue = new Set<Element>();
  /** Elements React kept no trace of, tried again once the others have shown where their component's code is. */
  const untraced = new Set<Element>();
  let loading = 0;
  let working = false;

  function remembered(element: Element, fiber: ReactFiber): ElementOrigin | null | undefined {
    const entry = resolved.get(element);
    if (!entry) return undefined;
    const evidence = evidenceOf(fiber);
    return entry.evidence.every((value, index) => value === evidence[index]) ? entry.origin : undefined;
  }

  /** An answer, or a promise after which to try again. */
  function attempt(element: Element, known: FiberLookups, final: boolean): ElementOrigin | null | "untraced" | Promise<void> {
    try {
      const fiber = reactFiber(element);
      // Only development builds keep track of where elements come from.
      if (!fiber || !("_debugOwner" in fiber)) return null;
      const before = remembered(element, fiber);
      if (before !== undefined) return before;
      const found = originOf(currentFiber(fiber, known), sources, places, known);
      if (found instanceof Promise || (found === "untraced" && !final)) return found;
      const origin = found === "untraced" ? null : found;
      resolved.set(element, { evidence: evidenceOf(fiber), origin });
      return origin;
    } catch {
      return null;
    }
  }

  function enqueue(element: Element): void {
    queue.add(element);
    if (working) return;
    working = true;
    void work();
  }

  async function work(): Promise<void> {
    await yieldToPage();
    const lastTry = new Set<Element>();
    while (queue.size > 0) {
      const until = performance.now() + SLICE_MS;
      // Only within one slice: the page may render again between two.
      const known: FiberLookups = new Map();
      for (const element of queue) {
        queue.delete(element);
        const origin = attempt(element, known, lastTry.delete(element));
        if (origin === "untraced") untraced.add(element);
        else if (origin instanceof Promise) {
          loading++;
          void origin.then(() => {
            loading--;
            enqueue(element);
          });
        } else {
          waiting.get(element)?.settle(origin);
          waiting.delete(element);
        }
        if (performance.now() >= until) break;
      }
      if (queue.size === 0 && loading === 0 && untraced.size > 0) {
        for (const element of untraced) {
          queue.add(element);
          lastTry.add(element);
        }
        untraced.clear();
      }
      if (queue.size > 0) await yieldToPage();
    }
    working = false;
  }

  function resolve(element: Element): Promise<ElementOrigin | null> {
    const pending = waiting.get(element);
    if (pending) return pending.promise;
    let settle!: (origin: ElementOrigin | null) => void;
    const promise = new Promise<ElementOrigin | null>((done) => { settle = done; });
    waiting.set(element, { promise, settle });
    enqueue(element);
    return promise;
  }

  return {
    peek(element, known = new Map()) {
      const origin = attempt(element, known, false);
      if (origin !== "untraced" && !(origin instanceof Promise)) return origin;
      void resolve(element);
      return undefined;
    },
    resolve,
  };
}
