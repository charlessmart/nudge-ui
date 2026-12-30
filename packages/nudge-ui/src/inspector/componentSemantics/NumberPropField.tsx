import { useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { Slider } from "../ui/Slider.tsx";
import { TextInput } from "../ui/TextInput.tsx";
import { createChangeHistoryGroup } from "../workspace/timeline.ts";
import { clampNumber, numberAtPosition, numberStep, numberText, sliderRange } from "./numberProp.ts";
import type { ComponentPropContract } from "./types.ts";

const LARGE_STEP = 10;

export function NumberPropField({ prop, value, onChange }: {
  readonly prop: ComponentPropContract;
  readonly value: number;
  readonly onChange: (value: number) => void;
}): ReactElement {
  const [draft, setDraft] = useState<string | null>(null);
  // One drag is one step to undo.
  const drag = useRef<ReturnType<typeof createChangeHistoryGroup> | null>(null);
  // Kept while dragging, or the step would follow the value it makes.
  const firstValue = useRef(value);
  const step = numberStep(prop, firstValue.current);
  const range = sliderRange(prop);
  const label = `${prop.name} component prop`;

  function set(next: number): void {
    if (next === value) return;
    if (drag.current) drag.current(() => onChange(next));
    else onChange(next);
  }

  function commit(): void {
    if (draft === null) return;
    setDraft(null);
    const typed = draft.trim() === "" ? Number.NaN : Number(draft);
    if (Number.isFinite(typed)) set(clampNumber(prop, typed));
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      const typed = draft === null || draft.trim() === "" ? value : Number(draft);
      setDraft(null);
      const direction = event.key === "ArrowUp" ? 1 : -1;
      set(clampNumber(prop, (Number.isFinite(typed) ? typed : value) + direction * step * (event.shiftKey ? LARGE_STEP : 1)));
    } else if (event.key === "Enter") {
      event.preventDefault();
      commit();
    } else if (event.key === "Escape" && draft !== null) {
      event.preventDefault();
      event.stopPropagation();
      setDraft(null);
    }
  }

  return (
    <span className="number-prop" data-has-range={range ? "true" : undefined}>
      {range ? (
        // The row is a label, which would move focus to the input on a click.
        <span className="number-prop__slider" onClick={(event) => event.preventDefault()}>
          <Slider
            label={label}
            dataTest={`component-prop-slider-${prop.name}`}
            filled
            position={(value - range.min) / (range.max - range.min)}
            valueMin={range.min}
            valueMax={range.max}
            valueNow={value}
            onChange={(position) => set(numberAtPosition(prop, range, step, position))}
            onStep={(direction, large) => set(clampNumber(prop, value + direction * step * (large ? LARGE_STEP : 1)))}
            onDragStateChange={(dragging) => { drag.current = dragging ? createChangeHistoryGroup() : null; }}
          />
        </span>
      ) : null}
      <TextInput
        compact={range !== null}
        className="number-prop__input"
        data-test={`component-prop-${prop.name}`}
        type="text"
        inputMode="decimal"
        aria-label={label}
        value={draft ?? numberText(value)}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={handleKeyDown}
      />
    </span>
  );
}
