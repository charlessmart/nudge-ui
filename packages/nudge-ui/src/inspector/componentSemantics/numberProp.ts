import type { ComponentPropContract } from "./types.ts";

type NumberProp = Pick<ComponentPropContract, "min" | "max" | "step" | "defaultValue">;

export function numberText(value: number): string {
  const rounded = Number(value.toFixed(10));
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

function decimals(value: number): number {
  const [digits = "", exponent = "0"] = numberText(value).split("e");
  return Math.max(0, (digits.split(".")[1]?.length ?? 0) - Number(exponent));
}

/** A slider needs both ends. Without them there is no telling where a value sits, or whether it can go below zero. */
export function sliderRange(prop: NumberProp): { min: number; max: number } | null {
  return prop.min !== undefined && prop.max !== undefined ? { min: prop.min, max: prop.max } : null;
}

/** Stays on whole numbers unless something says otherwise, since a count such as a recursion depth can hang on a fraction. */
export function numberStep(prop: NumberProp, value: number | undefined): number {
  if (prop.step !== undefined) return prop.step;
  const range = sliderRange(prop);
  if (range && range.max - range.min <= 1) return 0.01;
  const known = [prop.min, prop.max, prop.defaultValue, value].filter((item) => typeof item === "number");
  const places = Math.min(4, Math.max(0, ...known.map(decimals)));
  return Number((10 ** -places).toFixed(places));
}

export function clampNumber(prop: NumberProp, value: number): number {
  return Number(numberText(Math.min(prop.max ?? Infinity, Math.max(prop.min ?? -Infinity, value))));
}

/** Steps count from the start of the range, as they do for a range input. */
export function numberAtPosition(prop: NumberProp, range: { min: number; max: number }, step: number, position: number): number {
  if (position >= 1) return range.max;
  return clampNumber(prop, range.min + Math.round((position * (range.max - range.min)) / step) * step);
}
