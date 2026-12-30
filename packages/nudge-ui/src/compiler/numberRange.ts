export interface NumberRange {
  min?: number;
  max?: number;
  step?: number;
}

function tagNumber(comment: string, names: string): number | undefined {
  const match = new RegExp(`@(?:${names})\\s+([-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[-+]?\\d+)?)(?![\\w.])`, "i").exec(comment);
  const value = match ? Number(match[1]) : Number.NaN;
  return Number.isFinite(value) ? value : undefined;
}

/** `number` does not say how far a prop goes, so its comment can: `@min 0 @max 300 @step 5`. */
export function numberRangeFromComment(comment: string): NumberRange {
  const min = tagNumber(comment, "min|minimum");
  const max = tagNumber(comment, "max|maximum");
  const step = tagNumber(comment, "step|multipleOf");
  // A range that is the wrong way round says nothing.
  const usable = min === undefined || max === undefined || min < max;
  return {
    ...(usable && min !== undefined ? { min } : {}),
    ...(usable && max !== undefined ? { max } : {}),
    ...(step !== undefined && step > 0 ? { step } : {}),
  };
}
