import type { InvocationRef, RenderedInstanceRef } from "./editModel.ts";

export interface StructuralDelete {
  id: string;
  kind: "delete";
  target: RenderedInstanceRef;
  /** Hash-independent route where the target was captured. */
  route?: string;
  /** View identity where the target was captured. */
  state?: string;
}

export interface StructuralMove {
  id: string;
  kind: "move";
  target: RenderedInstanceRef;
  source: {
    parent: RenderedInstanceRef;
    /** Present when the parent renders this invocation's children, which are authored at its callsite. */
    childrenOf?: InvocationRef;
  };
  destination: {
    parent: RenderedInstanceRef;
    before: RenderedInstanceRef | null;
    childrenOf?: InvocationRef;
  };
  presentation: {
    sourceParentTag: string;
    destinationParentTag: string;
    fromIndex: number;
    toIndex: number;
  };
}

/** One element a wrap goes around, with where it is written so the prompt can point at that JSX. */
export interface WrappedElement {
  target: RenderedInstanceRef;
  /** The tag or component as written at `site`, such as `p` or `PlanCard`. */
  name: string;
  /**
   * `file:line:column` of the JSX the wrapper goes around: the element's own tag, or the callsite of the
   * outermost component it is the root of. Absent when the element is not traced to source.
   */
  site?: string;
}

/**
 * Puts adjacent sibling elements inside one new wrapper (ADR-0058). The wrapper's identity tags are derived from
 * `id`, so its styles are ordinary style records and later moves can address it.
 */
export interface StructuralWrap {
  id: string;
  kind: "wrap";
  /** Adjacent element siblings in document order; at least one. */
  targets: WrappedElement[];
  parent: RenderedInstanceRef;
  /** Descriptive evidence for the prompt and the changes log. */
  parentTag: string;
  /** Present when the parent renders this invocation's children, which are authored at its callsite. */
  childrenOf?: InvocationRef;
}

/**
 * Removes an element the page renders and keeps what it holds, which takes its place in its parent (ADR-0061).
 * The other half of a wrap: what a wrap adds around elements, an unwrap takes away.
 */
export interface StructuralUnwrap {
  id: string;
  kind: "unwrap";
  target: RenderedInstanceRef;
  /** Descriptive evidence for the prompt and the changes log. */
  targetTag: string;
  /** The elements it holds, in order, with where they are written, so a handoff can find them in the parent. */
  children: WrappedElement[];
  parent: RenderedInstanceRef;
  parentTag: string;
}

export type StructuralChange = StructuralDelete | StructuralMove | StructuralWrap | StructuralUnwrap;
export type StructuralProjectionStatus = "applied" | "missing" | "ambiguous" | "overridden";
export type StructuralProjectionReason =
  | "target"
  | "source-parent"
  | "destination-parent"
  | "anchor"
  | "illegal-destination"
  | "react-override";

export interface StructuralProjectionReport {
  changeId: string;
  status: StructuralProjectionStatus;
  /** Diagnostic only; never changes canonical structural intent. */
  reason?: StructuralProjectionReason;
}
