/** Shared Canvas heading style; lives in code because the app's document never loads inspector CSS. */
export function headingRule(selector: string, scale = "1"): string {
  return `${selector} { font-size: calc(24px * ${scale}); font-weight: 500; line-height: 1.2; letter-spacing: -0.01em; }`;
}
