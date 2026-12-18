import type { StyleDeclaration } from "../tokens/editActions.ts";

export type StyleReader = (property: string) => string;

export type TextWrap = "nowrap" | "wrap" | "pretty" | "balance";

export interface TextWrapChoice {
  value: TextWrap;
  label: string;
  description: string;
}

export const TEXT_WRAP_CHOICES: readonly TextWrapChoice[] = [
  { value: "nowrap", label: "None", description: "No wrapping" },
  { value: "wrap", label: "Normal", description: "Default wrapping" },
  { value: "pretty", label: "Pretty", description: "Avoids orphans" },
  { value: "balance", label: "Balance", description: "Spreads text evenly" },
];

export function keepsOneLine(read: StyleReader): boolean {
  const mode = read("text-wrap-mode");
  return mode ? mode === "nowrap" : read("white-space") === "nowrap";
}

export function readTextWrap(read: StyleReader): TextWrap {
  if (keepsOneLine(read)) return "nowrap";
  const style = read("text-wrap-style");
  return style === "pretty" || style === "balance" ? style : "wrap";
}

export function textWrapDeclarations(next: TextWrap): StyleDeclaration[] {
  return [{ property: "text-wrap", value: next }];
}
