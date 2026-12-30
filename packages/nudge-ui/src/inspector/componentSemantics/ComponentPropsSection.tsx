import type { ReactElement } from "react";
import type { SelectedElement } from "../selection/selectionStore.ts";
import { isComponentChange } from "../changes/types.ts";
import { useChanges } from "../drafts/store.ts";
import { FieldRow } from "../ui/FieldRow.tsx";
import { Select } from "../ui/Select.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { inspectRootInvocations } from "./adapterRegistry.ts";
import { editableComponentTargets } from "./index.ts";
import { setComponentProp } from "./changeAction.ts";
import { NumberPropField } from "./NumberPropField.tsx";
import type {
  ComponentPropContract,
  ComponentPropValue,
  EditableComponentTarget,
} from "./types.ts";

function pendingValue(
  target: EditableComponentTarget,
  prop: ComponentPropContract,
  changes: ReturnType<typeof useChanges>,
): ComponentPropValue | undefined {
  const pending = changes.find((change) =>
    isComponentChange(change)
    && change.target.framework === target.framework
    && change.target.callsiteId === target.meta.callsiteId
    && change.property === prop.name);
  if (pending && isComponentChange(pending)) return pending.after;
  // A prop that is not passed shows what the component falls back to.
  const passed = target.props[prop.name];
  const current = passed === undefined ? prop.defaultValue : passed;
  return typeof current === "string" || typeof current === "number" || typeof current === "boolean"
    ? current
    : undefined;
}

/** A number field cannot show the text that a loosely typed app can pass it. */
function fitsControl(prop: ComponentPropContract, value: ComponentPropValue | undefined): boolean {
  return prop.control === "number" ? typeof value === "number" && Number.isFinite(value) : value !== undefined;
}

function valueFromOption(prop: ComponentPropContract, serialized: string): ComponentPropValue {
  return prop.options.find((option) => String(option) === serialized) ?? serialized;
}

export interface ComponentPropsView {
  target: EditableComponentTarget;
  visibleProps: ComponentPropContract[];
  changes: ReturnType<typeof useChanges>;
}

/**
 * A component often wraps a library's, and both draw the same element. When the inner one has nothing to show, the one
 * around it is asked. A component that draws more than this element is not.
 */
export function useComponentProps(selected: SelectedElement | null): ComponentPropsView | null {
  const changes = useChanges();
  if (!selected) return null;
  const view = (target: EditableComponentTarget): ComponentPropsView | null => {
    const visibleProps = target.contract.props.filter((prop) =>
      prop.control !== "text" && fitsControl(prop, pendingValue(target, prop, changes)));
    return visibleProps.length === 0 ? null : { target, visibleProps, changes };
  };
  const [nearest, ...around] = editableComponentTargets(selected.componentTargets);
  if (!nearest) return null;
  const shown = view(nearest);
  if (shown || around.length === 0) return shown;
  const drawsElement = new Set(inspectRootInvocations(selected.domElement)?.map(({ callsiteId }) => callsiteId));
  for (const target of around) {
    if (!drawsElement.has(target.meta.callsiteId)) continue;
    const found = view(target);
    if (found) return found;
  }
  return null;
}

export function ComponentPropsSection({ selected }: { selected: SelectedElement }): ReactElement | null {
  const view = useComponentProps(selected);
  if (!view) return null;
  const { target, visibleProps, changes } = view;

  return (
    <section
      className="editor component-props"
      data-test="component-props-section"
      data-component={target.meta.componentName}
    >
      {target.livePreview === false ? (
        <div className="component-props__hint" data-test="component-props-prompt-only">
          Live preview isn't available here. Changes are added to the prompt.
        </div>
      ) : null}
      {visibleProps.map((prop) => {
        const current = pendingValue(target, prop, changes)!;
        return (
          <FieldRow
            key={prop.name}
            label={prop.name}
            property={prop.name}
            data-test="component-prop"
          >
            {prop.control === "boolean" ? (
              <SegmentedControl
                aria-label={`${prop.name} component prop`}
                data-test="component-prop-boolean"
                data-property={prop.name}
                value={current ? "true" : "false"}
                options={[
                  { value: "false", label: "Off" },
                  { value: "true", label: "On" },
                ]}
                onChange={(value) => setComponentProp(target, prop, value === "true")}
              />
            ) : prop.control === "number" && typeof current === "number" ? (
              <NumberPropField
                key={target.meta.callsiteId}
                prop={prop}
                value={current}
                onChange={(value) => setComponentProp(target, prop, value)}
              />
            ) : (
              <Select
                data-test={`component-prop-${prop.name}`}
                value={String(current)}
                options={prop.options.map((option) => ({
                  value: String(option),
                  label: String(option),
                }))}
                onValueChange={(value) =>
                  setComponentProp(target, prop, valueFromOption(prop, value))}
              />
            )}
          </FieldRow>
        );
      })}
    </section>
  );
}
