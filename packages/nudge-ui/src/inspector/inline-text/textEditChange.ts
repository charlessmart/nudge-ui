import { createComponentPropChange } from "../componentSemantics/changeModel.ts";
import type { TextBindingCandidate } from "../componentSemantics/textBinding.ts";
import type { ChangeRecord, TextContentChangeRecord } from "../changes/types.ts";
import { captureTextProjectionTarget } from "../projection/textProjection.ts";

export function prepareTextEditChange(candidate: TextBindingCandidate, after: string): ChangeRecord | null {
  const { binding, editableTarget, mountedCount = 1 } = candidate;
  if (binding.kind === "component-prop") {
    const prop = editableTarget?.contract.props.find((item) =>
      item.name === binding.property && item.control === "text");
    if (!editableTarget || !prop) return null;
    const target = mountedCount > 1
      ? captureTextProjectionTarget(candidate.element, candidate.before, candidate.textNode)
      : null;
    return createComponentPropChange(editableTarget, prop, after, {
      scope: "source-site",
      evidence: mountedCount > 1 ? {
        occurrence: target?.occurrence ?? 0,
        props: target?.props ?? candidate.element.getAttribute("data-cprops"),
        ariaLabel: target?.ariaLabel ?? candidate.element.getAttribute("aria-label"),
        beforeText: candidate.before,
        mountedCount,
      } : undefined,
    });
  }
  const source = candidate.renderedSource;
  if (!source?.selector) return null;
  return {
    kind: "text-content",
    id: `text-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`,
    target: binding.target,
    source: {
      file: source.file,
      line: source.line,
      column: source.column,
      component: source.component,
    },
    selector: source.selector,
    before: candidate.before,
    after,
    authoredAs: source.authoredAs,
    scope: candidate.scope,
    evidence: source.evidence,
  } satisfies TextContentChangeRecord;
}
