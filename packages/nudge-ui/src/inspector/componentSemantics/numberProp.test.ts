import { describe, expect, it } from "vitest";
import { clampNumber, numberAtPosition, numberStep, numberText, sliderRange } from "./numberProp.ts";

describe("number props", () => {
  it("has a slider only with both ends", () => {
    expect(sliderRange({ min: 0, max: 4 })).toEqual({ min: 0, max: 4 });
    expect(sliderRange({ min: 0 })).toBeNull();
    expect(sliderRange({})).toBeNull();
  });

  it("stays on whole numbers unless something has decimals", () => {
    expect(numberStep({ min: 1, max: 6 }, 4)).toBe(1);
    expect(numberStep({ min: 0, max: 1 }, 1)).toBe(0.01);
    expect(numberStep({ min: 0, max: 4 }, 1.37)).toBe(0.01);
    expect(numberStep({ defaultValue: 0.5 }, 2)).toBe(0.1);
    expect(numberStep({ min: 0, max: 1, step: 0.25 }, 0.1)).toBe(0.25);
  });

  it("lands on steps, and always reaches the ends", () => {
    const prop = { min: -1, max: 1 };
    expect(numberAtPosition(prop, prop, 0.1, 0)).toBe(-1);
    expect(numberAtPosition(prop, prop, 0.1, 0.66)).toBe(0.3);
    expect(numberAtPosition(prop, prop, 0.3, 1)).toBe(1);
  });

  it("keeps to the ends it has, and allows anything without them", () => {
    expect(clampNumber({ min: 0, max: 10 }, -4)).toBe(0);
    expect(clampNumber({ min: 0 }, 400)).toBe(400);
    expect(clampNumber({}, -400)).toBe(-400);
    expect(numberText(0.1 + 0.2)).toBe("0.3");
  });
});
