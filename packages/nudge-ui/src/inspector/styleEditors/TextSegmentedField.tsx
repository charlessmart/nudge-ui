import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { setStyles, type StyleDeclaration, type StyleEditMetadata } from "../tokens/editActions.ts";
import { getStateStyleValue } from "../shell/stateValue.ts";
import { AtRuleIndicator, useFieldAtRules } from "../ui/AtRuleContext.tsx";
import { InlineStyleBlockedTooltip } from "../ui/InlineStyleWarning.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import type { EditTarget } from "../selection/editTarget.ts";
import { inlineBlockedBy } from "./inlineAuthored.ts";

export interface TextSegmentOption {
  value: string;
  label: string;
  icon: ReactElement;
}

export interface TextSegmentedFieldProps {
  property: string;
  label: string;
  element: HTMLElement;
  elements: readonly HTMLElement[];
  editTarget: EditTarget;
  defaultValue: string;
  options: TextSegmentOption[];
  testIdPrefix?: string;
  editMetadata?: StyleEditMetadata;
  revision?: number;
  write?: (value: string) => StyleDeclaration[];
  disabledReason?: string;
}

export function TextSegmentedField(props: TextSegmentedFieldProps): ReactElement {
  const {
    property, label, element, elements, editTarget, defaultValue, options,
    testIdPrefix = "typography-align", editMetadata, revision = 0, write, disabledReason,
  } = props;
  const atRules = useFieldAtRules(property);
  const blockedBy = inlineBlockedBy(elements, property);
  const disabled = blockedBy !== null || disabledReason !== undefined;
  const readOne = (target: HTMLElement) => normalizeKeyword(property, getStateStyleValue(target, property, defaultValue));
  const readValues = () => elements.map(readOne);
  const initialValues = readValues();
  const isMixed = initialValues.some((value) => value !== initialValues[0]);
  const [current, setCurrent] = useState<string | null>(() => isMixed ? null : readOne(element));

  useEffect(() => {
    const values = readValues();
    setCurrent(values.some((value) => value !== values[0]) ? null : readOne(element));
  }, [defaultValue, element, elements, property, revision]);

  function handleChange(value: string): void {
    if (disabled) return;
    setCurrent(value);
    setStyles(editTarget, write ? write(value) : [{ property, value }], editMetadata);
  }

  const control = (
    <SegmentedControl
      value={current}
      aria-label={label}
      data-property={property}
      disabled={disabled}
      tooltips
      options={options.map((option) => ({
        value: option.value,
        label: option.label,
        icon: option.icon,
        testId: `${testIdPrefix}-${property}-${option.value}`,
      }))}
      onChange={handleChange}
    />
  );

  return (
    <div className="typography__alignment-field">
      {isMixed || current === null && elements.length > 1 ? (
        <span className="typography__mixed" data-test={`typography-mixed-${property}`}>Mixed</span>
      ) : null}
      {disabledReason !== undefined && blockedBy === null ? (
        <Tooltip content={disabledReason} stableTrigger>{control}</Tooltip>
      ) : (
        <InlineStyleBlockedTooltip blockedBy={blockedBy}>{control}</InlineStyleBlockedTooltip>
      )}
      <AtRuleIndicator atRules={atRules} />
    </div>
  );
}

function normalizeKeyword(property: string, value: string): string {
  if (property !== "text-align") return value;
  if (value === "start") return "left";
  if (value === "end") return "right";
  return value;
}
