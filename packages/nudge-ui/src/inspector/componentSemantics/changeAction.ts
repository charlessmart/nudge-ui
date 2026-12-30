import { appendChange, revertChange } from "../drafts/store.ts";
import type {
  ComponentPropContract,
  ComponentPropValue,
  EditableComponentTarget,
} from "./types.ts";
import { createComponentPropChange } from "./changeModel.ts";

export { createComponentPropChange } from "./changeModel.ts";

export function setComponentProp(
  target: EditableComponentTarget,
  prop: ComponentPropContract,
  value: ComponentPropValue,
): void {
  const change = createComponentPropChange(target, prop, value);
  // Back at what the component does by itself, there is nothing to ask for.
  if (target.props[prop.name] === undefined && value === prop.defaultValue) revertChange(change);
  else appendChange(change);
}
