import type { InvocationRef, RenderedInstanceRef } from "./editModel.ts";

export interface StructuralDelete {
  id: string;
  kind: "delete";
  page?: string;
  target: RenderedInstanceRef;
  route?: string;
  state?: string;
}

export interface StructuralMove {
  id: string;
  kind: "move";
  page?: string;
  target: RenderedInstanceRef;
  source: {
    parent: RenderedInstanceRef;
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

export interface WrappedElement {
  target: RenderedInstanceRef;
  name: string;
  site?: string;
}

export interface StructuralWrap {
  id: string;
  kind: "wrap";
  page?: string;
  targets: WrappedElement[];
  parent: RenderedInstanceRef;
  parentTag: string;
  childrenOf?: InvocationRef;
}

export interface StructuralUnwrap {
  id: string;
  kind: "unwrap";
  page?: string;
  target: RenderedInstanceRef;
  targetTag: string;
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
  reason?: StructuralProjectionReason;
}
