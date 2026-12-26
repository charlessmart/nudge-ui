export interface VarReference {
  readonly name: string;
  readonly fallback?: string;
}

export function parseSingleVarReference(value: string): VarReference | null {
  const trimmed = value.trim();
  if (!/^var\(/i.test(trimmed)) return null;
  let depth = 0;
  let comma = -1;
  for (let index = 3; index < trimmed.length; index++) {
    const char = trimmed[index];
    if (char === "(") {
      depth++;
      continue;
    }
    if (char === ")") {
      depth--;
      if (depth !== 0) continue;
      if (index !== trimmed.length - 1) return null;
      const body = trimmed.slice(4, index);
      const name = (comma < 0 ? body : body.slice(0, comma - 4)).trim();
      if (!/^--[\w-]+$/.test(name)) return null;
      const fallback = comma < 0 ? undefined : body.slice(comma - 3).trim();
      return fallback ? { name, fallback } : { name };
    }
    if (char === "," && depth === 1 && comma < 0) comma = index;
  }
  return null;
}

export function isSingleVarReference(value: string): boolean {
  return parseSingleVarReference(value) !== null;
}

export function isCalcExpression(value: string): boolean {
  return /\bcalc\s*\(/i.test(value);
}

export function extractVarCalls(value: string): Array<{ name: string; fallback?: string }> {
  const calls: Array<{ name: string; fallback?: string }> = [];
  let i = 0;
  while (i < value.length) {
    const start = value.indexOf("var(", i);
    if (start < 0) break;
    let depth = 1;
    let j = start + 4;
    let comma = -1;
    while (j < value.length && depth > 0) {
      const char = value[j];
      if (char === "(") depth++;
      else if (char === ")") depth--;
      else if (char === "," && depth === 1 && comma < 0) comma = j;
      j++;
    }
    const body = value.slice(start + 4, Math.max(start + 4, j - 1)).trim();
    const name = (body.slice(0, comma < 0 ? body.length : comma - start - 4).trim().match(/^--[\w-]+/) ?? [])[0];
    if (name) {
      const fallback = comma >= 0 ? value.slice(comma + 1, Math.max(comma + 1, j - 1)).trim() : undefined;
      calls.push({ name, fallback });
    }
    i = Math.max(j, start + 4);
  }
  return calls;
}

/** Replaces each var() that `lookup` knows, or its fallback when `lookup` returns null; undefined leaves the call as written. */
export function substituteVars(value: string, lookup: (name: string) => string | null | undefined, depth = 0): string {
  if (depth > 12) return value;
  let result = "";
  let rest = value;
  for (let start = rest.search(/\bvar\(/); start >= 0; start = rest.search(/\bvar\(/)) {
    let end = start + 4;
    for (let open = 1; end < rest.length && open > 0; end += 1) {
      if (rest[end] === "(") open += 1;
      else if (rest[end] === ")") open -= 1;
    }
    const body = rest.slice(start + 4, end - 1);
    const comma = body.indexOf(",");
    const known = lookup((comma < 0 ? body : body.slice(0, comma)).trim());
    const next = known === null && comma >= 0 ? body.slice(comma + 1) : known;
    result += rest.slice(0, start);
    if (next === null || next === undefined) {
      const fallback = comma < 0 ? "" : `,${substituteVars(body.slice(comma + 1), lookup, depth + 1)}`;
      result += `var(${comma < 0 ? body : body.slice(0, comma)}${fallback})`;
    } else {
      result += substituteVars(next, lookup, depth + 1);
    }
    rest = rest.slice(end);
  }
  return result + rest;
}

export function topLevelSlashIndex(value: string): number {
  let depth = 0;
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (char === "(") depth++;
    else if (char === ")") depth = Math.max(0, depth - 1);
    else if (char === "/" && depth === 0) return index;
  }
  return -1;
}

export function splitTopLevel(s: string, sep?: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")") depth--;
    else if (depth === 0 && sep && s[i] === sep) {
      parts.push(s.slice(start, i));
      start = i + 1;
    } else if (depth === 0 && !sep && (s[i] === " " || s[i] === ">" || s[i] === "+" || s[i] === "~")) {
      if (i > start) parts.push(s.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = s.slice(start).trim();
  if (last) parts.push(last);
  return parts;
}

export function splitTopLevelWhitespace(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;

  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (quote) {
      if (char === quote && value[i - 1] !== "\\") quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "(" || char === "[") {
      depth++;
    } else if (char === ")" || char === "]") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && /\s/.test(char ?? "")) {
      if (i > start) parts.push(value.slice(start, i));
      start = i + 1;
    }
  }

  if (start < value.length) parts.push(value.slice(start));
  return parts;
}
