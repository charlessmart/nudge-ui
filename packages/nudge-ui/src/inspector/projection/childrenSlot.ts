import type { InvocationRef } from "../changes/editModel.ts";
import { inspectComponentTargets, inspectRootInvocations } from "../componentSemantics/adapterRegistry.ts";
import type { RuntimeComponentTarget } from "../componentSemantics/types.ts";
import { parseDataSrc, type ParsedSrc } from "../selection/resolveSelection.ts";
import { isRuntimeGeneratedSource } from "../runtime/staticHtmlRuntimeIdentity.ts";

const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";

function authoredSource(element: Element): ParsedSrc | null {
  const src = element.getAttribute("data-src");
  return src && !isRuntimeGeneratedSource(src) ? parseDataSrc(src) : null;
}

function authoredSites(child: Element): ParsedSrc[] {
  const roots = child.namespaceURI === HTML_NAMESPACE ? inspectRootInvocations(child as HTMLElement) ?? [] : [];
  return [authoredSource(child), ...roots.map(({ callsiteId }) => parseDataSrc(callsiteId))]
    .filter((site): site is ParsedSrc => site !== null);
}

function precedes(callsite: ParsedSrc, child: ParsedSrc): boolean {
  return callsite.line < child.line || (callsite.line === child.line && callsite.column < child.column);
}

type ChildEvidence = { kind: "slot"; invocation: InvocationRef } | { kind: "parent" } | { kind: "unknown" };

function evidenceOf(child: Element, parentSource: ParsedSrc, targets: readonly RuntimeComponentTarget[]): ChildEvidence {
  const sites = authoredSites(child);
  for (const site of sites) {
    const owner = targets.find(({ meta }) => meta.file === site.file && precedes(meta, site));
    if (owner) return { kind: "slot", invocation: { callsiteId: owner.meta.callsiteId, componentName: owner.meta.componentName } };
  }
  return sites.some((site) => site.file === parentSource.file) ? { kind: "parent" } : { kind: "unknown" };
}

function soleRootInvocation(parent: HTMLElement): InvocationRef | null {
  const roots = inspectRootInvocations(parent);
  const root = roots?.length === 1 ? roots[0]! : null;
  if (!root || root.callsiteId === parent.getAttribute("data-src")) return null;
  return { callsiteId: root.callsiteId, componentName: root.componentName };
}

export function childrenSlotInvocation(parent: HTMLElement, children: readonly Element[]): InvocationRef | null {
  const parentSource = authoredSource(parent);
  if (!parentSource) return null;
  const targets = inspectComponentTargets(parent);
  let authoredWithParent = false;
  for (const child of children) {
    const evidence = evidenceOf(child, parentSource, targets);
    if (evidence.kind === "slot") return evidence.invocation;
    if (evidence.kind === "parent") authoredWithParent = true;
  }
  return authoredWithParent ? null : soleRootInvocation(parent);
}

export function sourceSlotInvocation(parent: HTMLElement, moved: Element): InvocationRef | null {
  const parentSource = authoredSource(parent);
  if (!parentSource) return null;
  const evidence = evidenceOf(moved, parentSource, inspectComponentTargets(parent));
  return evidence.kind === "slot" ? evidence.invocation : null;
}
