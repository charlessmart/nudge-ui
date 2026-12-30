export type ComponentPropValue = string | number | boolean;

export interface ComponentPropContract {
  name: string;
  control: "select" | "boolean" | "number" | "text";
  options: ComponentPropValue[];
  optional: boolean;
  defaultValue?: ComponentPropValue;
  /** Of a number, when its comment says so. */
  min?: number;
  max?: number;
  step?: number;
}

export interface ComponentContract {
  componentId: string;
  name: string;
  file: string;
  props: ComponentPropContract[];
  provenance: "typescript" | "package-manifest";
  role?: "wrapper";
}

export type AuthoredInvocationPropKind = "literal" | "expression" | "spread";

export interface ComponentInvocationMeta {
  callsiteId: string;
  componentId: string;
  componentName: string;
  file: string;
  line: number;
  column: number;
  authoredProps: Record<string, AuthoredInvocationPropKind>;
}
