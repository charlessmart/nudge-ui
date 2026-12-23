import type { ComponentStep } from "../changes/editModel.ts";
import {
  componentFunction,
  componentHash,
  componentName,
  currentFiber,
  parentFiber,
  reactFiber,
  slotOf,
  type FiberLookups,
  type ReactFiber,
} from "./reactFiberTree.ts";

/** Enough to tell the uses of a shared component apart. */
const KEPT_STEPS = 4;

/** The components that an element comes from, nearest first. Null for an element React did not create. */
export function readComponentTrail(element: Element, limit: number = KEPT_STEPS): readonly ComponentStep[] | null {
  try {
    const start = reactFiber(element);
    if (!start) return null;
    const known: FiberLookups = new Map();
    const steps: ComponentStep[] = [];
    let path: string[] = [];
    let keys: string[] = [];
    for (let fiber: ReactFiber | null = currentFiber(start, known); fiber && steps.length < limit; fiber = parentFiber(fiber, known)) {
      if (typeof fiber.type === "string") path.unshift(`${fiber.type}:${slotOf(fiber, known)}`);
      const component = componentFunction(fiber.type);
      if (!component) {
        if (fiber.key != null) keys.unshift(fiber.key);
        continue;
      }
      // memo adds a fiber of its own around the component, and that one carries the key and the place.
      for (let outer = parentFiber(fiber, known); outer && componentFunction(outer.type) === component && outer.type !== fiber.type; outer = parentFiber(outer, known)) {
        fiber = outer;
      }
      if (fiber.key != null) keys.unshift(fiber.key);
      steps.push({
        name: componentName(fiber),
        hash: componentHash(component),
        keys,
        path: path.join(">"),
        slot: slotOf(fiber, known),
      });
      path = [];
      keys = [];
    }
    return steps;
  } catch {
    return null;
  }
}

/** The part of an edit's evidence that only React has. It says nothing about an element that React did not create. */
export function trailEvidence(element: Element): { trail?: readonly ComponentStep[] } {
  const trail = readComponentTrail(element);
  return trail?.length ? { trail } : {};
}

function isSameCode(one: ComponentStep, other: ComponentStep): boolean {
  return one.hash === other.hash && one.name === other.name && one.path === other.path;
}

function isSameInstance(one: ComponentStep, other: ComponentStep): boolean {
  return one.slot === other.slot && one.keys.length === other.keys.length && one.keys.every((key, index) => key === other.keys[index]);
}

export interface Kinship {
  /** How many components, counted from the nearest, are the same ones and draw the element at the same place. */
  readonly code: number;
  /** How many of those are also the same instances. */
  readonly instances: number;
}

/** What an element has in common with the one that `trail` is about. Null when even the nearest component is another. */
export function kinship(trail: readonly ComponentStep[], element: Element): Kinship | null {
  const [nearest] = readComponentTrail(element, 1) ?? [];
  if (!nearest || !trail[0] || !isSameCode(trail[0], nearest)) return null;
  const other = readComponentTrail(element, trail.length) ?? [];
  let code = 0;
  while (code < trail.length && code < other.length && isSameCode(trail[code]!, other[code]!)) code++;
  let instances = 0;
  while (instances < code && isSameInstance(trail[instances]!, other[instances]!)) instances++;
  return { code, instances };
}
