import type { ComponentContract } from "../types.ts";
import {
  VARIANT_ATTRIBUTE,
  variantAttributeValue,
  variantPropNames,
  variantTokensForProps,
} from "../variantMarkers.ts";
import { invocationProps, mountedCallsites } from "./callsites.ts";
import { isHostOutput, type Fiber } from "./fibers.ts";
import { onCommit, trackedRoots, type FiberRoot } from "./devtoolsHook.ts";

const HOST_COMPONENT_TAG = 5;

let contracts: readonly ComponentContract[] = [];

let stamped = new Map<Element, string>();
let running = false;
let queued = false;
let contractCache: { source: readonly ComponentContract[]; byId: Map<string, ComponentContract>; byName: Map<string, ComponentContract> } | null = null;

function variantContracts() {
  const source = contracts;
  if (contractCache?.source === source) return contractCache;
  const byId = new Map<string, ComponentContract>();
  const byName = new Map<string, ComponentContract>();
  for (const contract of source) {
    if (variantPropNames(contract).length === 0) continue;
    byId.set(contract.componentId, contract);
    byName.set(contract.name, byName.has(contract.name) ? byName.get(contract.name)! : contract);
  }
  contractCache = { source, byId, byName };
  return contractCache;
}

function topLevelHosts(fiber: Fiber, into: Element[]): void {
  for (let child = fiber.child ?? null; child; child = child.sibling ?? null) {
    if (isHostOutput(child)) {
      if (child.tag === HOST_COMPONENT_TAG && child.stateNode instanceof Element) into.push(child.stateNode);
    } else {
      topLevelHosts(child, into);
    }
  }
}

function collect(root: FiberRoot, into: Map<Element, Set<string>>): void {
  const { byId, byName } = variantContracts();
  for (const { meta, fibers } of mountedCallsites(root).values()) {
    const contract = byId.get(meta.componentId) ?? byName.get(meta.componentName);
    if (!contract) continue;
    for (const fiber of fibers) {
      const tokens = variantTokensForProps(contract, invocationProps(fiber));
      if (tokens.length === 0) continue;
      const hosts: Element[] = [];
      topLevelHosts(fiber, hosts);
      for (const host of hosts) into.set(host, new Set([...(into.get(host) ?? []), ...tokens]));
    }
  }
}

function stampVariantMarkers(): void {
  const next = new Map<Element, Set<string>>();
  if (variantContracts().byId.size > 0) for (const root of trackedRoots()) collect(root, next);
  const applied = new Map<Element, string>();
  for (const [element, tokens] of next) {
    const value = variantAttributeValue(tokens);
    applied.set(element, value);
    if (element.getAttribute(VARIANT_ATTRIBUTE) !== value) element.setAttribute(VARIANT_ATTRIBUTE, value);
  }
  for (const [element, value] of stamped) {
    if (!applied.has(element) && element.getAttribute(VARIANT_ATTRIBUTE) === value) element.removeAttribute(VARIANT_ATTRIBUTE);
  }
  stamped = applied;
}

function schedule(): void {
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    if (running) stampVariantMarkers();
  });
}

export function setVariantContracts(next: readonly ComponentContract[]): void {
  contracts = next;
  schedule();
}

export function startVariantMarkers(): () => void {
  running = true;
  const stopObserving = onCommit(schedule);
  schedule();
  return () => {
    running = false;
    stopObserving();
    contractCache = null;
    for (const [element, value] of stamped) {
      if (element.getAttribute(VARIANT_ATTRIBUTE) === value) element.removeAttribute(VARIANT_ATTRIBUTE);
    }
    stamped = new Map();
  };
}
