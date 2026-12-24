import { onCommit } from "../componentSemantics/react/devtoolsHook.ts";
import {
  componentFunction,
  currentFiber,
  hostPath,
  isFiber,
  parentFiber,
  reactFiber,
  type FiberLookups,
  type ReactFiber,
} from "./reactFiberTree.ts";
import type { ElementOrigin, OriginReader } from "./reactOrigin.ts";

const POSITION = /^(.+):(\d+):(\d+)$/;
const MAX_COMPONENTS = 60;
/** React takes over a server-rendered page in pieces, some of them well after it has loaded. */
const HYDRATES_WITHIN_MS = 15_000;

/** What the build step wrote on the tag that a component was made with. */
function tagSource(fiber: ReactFiber | null | undefined): unknown {
  return fiber?.memoizedProps?.["data-src"];
}

function hasPosition(fiber: ReactFiber): boolean {
  const src = tagSource(fiber);
  return typeof src === "string" && POSITION.test(src);
}

/** The component that made this. Something made outside any component, such as a shared icon, belongs to the component it was put into. */
function madeBy(fiber: ReactFiber, known: FiberLookups): ReactFiber | null {
  const owner = fiber._debugOwner;
  if (owner) return isFiber(owner) ? currentFiber(owner, known) : null;
  for (let above = parentFiber(fiber, known); above; above = parentFiber(above, known)) {
    if (componentFunction(above.type)) return above;
    if (hasPosition(above)) return null;
  }
  return null;
}

/** The nearest component around `host` whose tag is in the user's code. */
function componentInApp(host: ReactFiber, known: FiberLookups): ReactFiber | null {
  let component = madeBy(host, known);
  for (let step = 0; component && !hasPosition(component) && step < MAX_COMPONENTS; step++) component = madeBy(component, known);
  return component && hasPosition(component) ? component : null;
}

/** What one component instance drew through installed packages. */
interface Drawn {
  readonly elements: Set<Element>;
  /** React keeps two versions of a fiber. This is what both said when the elements got their origin. */
  sources: readonly [unknown, unknown];
}

/**
 * The build step writes a position on every tag in the user's code, but an element that an installed package draws has none.
 * React does keep which component made each element, and that leads to the tag in the user's code that it came from.
 */
export function createPackageOriginReader(): OriginReader {
  const drawn = new Map<ReactFiber, Drawn>();
  /** Server-rendered elements that React has not taken over yet. */
  const waiting = new Set<Element>();
  const startedAt = performance.now();

  function remember(component: ReactFiber, element: Element): void {
    const fiber = component.alternate && drawn.has(component.alternate) ? component.alternate : component;
    const sources = [tagSource(fiber), tagSource(fiber.alternate)] as const;
    const known = drawn.get(fiber);
    if (!known) drawn.set(fiber, { elements: new Set([element]), sources });
    else {
      known.elements.add(element);
      known.sources = sources;
    }
  }

  function peek(element: Element, known: FiberLookups = new Map()): ElementOrigin | null {
    const fiber = reactFiber(element);
    if (!fiber) {
      if (performance.now() - startedAt < HYDRATES_WITHIN_MS) waiting.add(element);
      return null;
    }
    const host = currentFiber(fiber, known);
    const component = componentInApp(host, known);
    if (!component) return null;
    const [, file, line, column] = POSITION.exec(String(tagSource(component)))!;
    remember(component, element);
    return {
      position: { file: file!, line: Number(line), column: Number(column) },
      component: null,
      inside: { component: String(component.memoizedProps?.["data-cid"] ?? "Anonymous"), path: hostPath(host, component, known) },
      lines: null,
    };
  }

  /** Elements that got a React component, or whose component now comes from another tag or another line. */
  function changedElements(): Set<Element> {
    const changed = new Set<Element>();
    for (const element of waiting) {
      if (reactFiber(element)) changed.add(element);
      else if (element.isConnected && performance.now() - startedAt < HYDRATES_WITHIN_MS) continue;
      waiting.delete(element);
    }
    for (const [fiber, { elements, sources }] of drawn) {
      for (const element of elements) {
        if (element.isConnected) break;
        elements.delete(element);
      }
      if (elements.size === 0) drawn.delete(fiber);
      else if (tagSource(fiber) !== sources[0] || tagSource(fiber.alternate) !== sources[1]) {
        for (const element of elements) changed.add(element);
      }
    }
    return changed;
  }

  return {
    peek,
    resolve: async (element) => peek(element),
    watch: (listener) => onCommit(() => {
      const changed = changedElements();
      if (changed.size > 0) listener(changed);
    }),
  };
}
