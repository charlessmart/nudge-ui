export function escapeCssString(value: string): string {
  // Hex-escape quotes, backslashes, and control characters so CSS strings cannot end early.
  if (!/["\\\0-\x1f\x7f]/.test(value)) return value;
  let escaped = "";
  for (const character of value) {
    if (/^[A-Za-z0-9 _-]$/.test(character)) {
      escaped += character;
      continue;
    }
    escaped += `\\${character.codePointAt(0)!.toString(16)} `;
  }
  return escaped;
}

export function escapeAttrValue(value: string): string {
  return escapeCssString(value);
}
