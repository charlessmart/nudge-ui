import type { ComponentOverride, ComponentRootInvocation, ComponentRuntimeAdapter, RuntimeComponentTarget } from "../types.ts";
import { decodeCallsites, MODULE_CALLSITES, type ModuleCallsites } from "../../../compiler/callsiteRecords.ts";
import { registerHostRuntimeAdapter } from "../runtimeBridge.ts";
import { findFiber } from "./fibers.ts";
import {
  callsiteMultiplicity,
  canPreviewLive,
  invocationProps,
  invocationsAbove,
  keepOverridesApplied,
  registerReactCallsites,
  replaceCallsiteOverrides,
  rootInvocations,
} from "./callsites.ts";
import { setVariantContracts, startVariantMarkers } from "./variantStamper.ts";

export function inspectReactComponentTargets(element: HTMLElement): RuntimeComponentTarget[] {
  const host = findFiber(element);
  if (!host) return [];
  const { invocations, root } = invocationsAbove(host);
  const live = canPreviewLive(root);
  return invocations.map(({ meta, fiber }) => ({
    framework: "react",
    meta,
    props: invocationProps(fiber),
    mountedCount: callsiteMultiplicity(meta.callsiteId, root) ?? undefined,
    ...(live ? {} : { livePreview: false }),
  }));
}

export function inspectReactRootInvocations(element: HTMLElement): ComponentRootInvocation[] | null {
  const host = findFiber(element);
  return host && rootInvocations(host);
}

export function replaceReactComponentOverrides(overrides: ComponentOverride[]): void {
  const next = new Map<string, Record<string, unknown>>();
  for (const { framework, callsiteId, prop, value } of overrides) {
    if (framework !== "react") continue;
    next.set(callsiteId, { ...next.get(callsiteId), [prop]: value });
  }
  replaceCallsiteOverrides(next);
}

export const reactComponentRuntimeAdapter: ComponentRuntimeAdapter = {
  framework: "react",
  inspect: inspectReactComponentTargets,
  replaceOverrides: replaceReactComponentOverrides,
  getCallsiteMultiplicity: (callsiteId) => callsiteMultiplicity(callsiteId),
  rootInvocations: inspectReactRootInvocations,
  replaceVariantContracts: setVariantContracts,
};

/** The app's modules leave what they say about their components in a list, some before this starts and some after. */
function readModuleCallsites(): () => void {
  const page = globalThis as typeof globalThis & { [MODULE_CALLSITES]?: ModuleCallsites[] };
  const list = page[MODULE_CALLSITES] ??= [];
  const read = (modules: readonly ModuleCallsites[]): void => registerReactCallsites(modules.flatMap(decodeCallsites));
  read(list.splice(0));
  list.push = (...modules) => {
    read(modules);
    return list.length;
  };
  return () => void Reflect.deleteProperty(list, "push");
}

/** Runs in the page that draws the app. */
export function startReactComponentRuntime(): () => void {
  const stops = [
    readModuleCallsites(),
    keepOverridesApplied(),
    startVariantMarkers(),
    registerHostRuntimeAdapter(reactComponentRuntimeAdapter),
  ];
  return () => {
    for (const stop of stops) stop();
    replaceCallsiteOverrides(new Map());
  };
}
