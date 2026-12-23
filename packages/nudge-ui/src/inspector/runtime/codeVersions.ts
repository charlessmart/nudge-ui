/** A source file at one moment, line by line. */
export type FileText = readonly string[];

export interface CodeVersion {
  readonly text: FileText;
  /** When a page first showed it. The later of two versions is the newer one. */
  readonly since: number;
}

/** A version of a file that a page shows. */
export interface ShownCode {
  readonly path: string;
  readonly version: CodeVersion;
  /** What it took the place of on that page, and where elements that outlived the change say their code went. */
  readonly replaced?: { readonly text: FileText; readonly seen: readonly (readonly [from: string, to: string])[] };
}

export interface CodeChange {
  readonly before: FileText;
  readonly after: FileText;
  readonly seen?: ReadonlyMap<string, string>;
}

/** Both count from 1. The column is that of a tag's name, or of whatever else is written there. */
interface Place {
  readonly line: number;
  readonly column: number;
}

type RowPair = readonly [before: number, after: number];

interface Comparison {
  /** Rows whose text is in both versions, in the same order. Indentation does not count. */
  readonly kept: ReadonlyMap<number, number>;
  /** Rows that were cut and pasted elsewhere. */
  readonly moved: ReadonlyMap<number, number>;
}

/** A line that is about one thing only, unlike `<div>` or `);`. */
const TELLING = /^<[A-Z]|\w\W+\w/;

export function sameText(one: FileText, other: FileText): boolean {
  return one === other || (one.length === other.length && one.every((line, row) => line === other[row]));
}

/** The rows that hold a line which no other row in the list has. */
function rowsByLine(rows: readonly number[], text: FileText): Map<string, number | null> {
  const found = new Map<string, number | null>();
  for (const row of rows) found.set(text[row]!, found.has(text[row]!) ? null : row);
  return found;
}

function pairsOfUniqueLines(rows: readonly number[], text: FileText, newRows: readonly number[], newText: FileText): RowPair[] {
  const there = rowsByLine(newRows, newText);
  return [...rowsByLine(rows, text)].flatMap(([line, row]) => {
    const newRow = there.get(line) ?? null;
    return line === "" || row === null || newRow === null ? [] : [[row, newRow] as const];
  });
}

/** The longest series of pairs that goes forward in both versions. */
function inOrder(pairs: readonly RowPair[]): RowPair[] {
  /** The last pair of the best series of each length. */
  const ends: number[] = [];
  const previous: number[] = [];
  for (const [index, [, newRow]] of pairs.entries()) {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[ends[middle]!]![1] < newRow) low = middle + 1;
      else high = middle;
    }
    previous.push(low > 0 ? ends[low - 1]! : -1);
    ends[low] = index;
  }
  const series: RowPair[] = [];
  for (let index = ends.at(-1) ?? -1; index >= 0; index = previous[index]!) series.unshift(pairs[index]!);
  return series;
}

function rowsBetween(from: number, to: number): number[] {
  return Array.from({ length: Math.max(0, to - from) }, (_, index) => from + index);
}

function compare(before: FileText, after: FileText): Comparison {
  const old = before.map((line) => line.trim());
  const now = after.map((line) => line.trim());
  const kept = new Map<number, number>();
  const match = (from: number, to: number, newFrom: number, newTo: number): void => {
    // From the end first: what tells one `<div>` from another is what follows it.
    while (from < to && newFrom < newTo && old[to - 1] === now[newTo - 1]) kept.set(--to, --newTo);
    while (from < to && newFrom < newTo && old[from] === now[newFrom]) kept.set(from++, newFrom++);
    const anchors = inOrder(pairsOfUniqueLines(rowsBetween(from, to), old, rowsBetween(newFrom, newTo), now));
    for (const [row, newRow] of anchors) {
      match(from, row, newFrom, newRow);
      kept.set(row, newRow);
      from = row + 1;
      newFrom = newRow + 1;
    }
    if (anchors.length > 0) match(from, to, newFrom, newTo);
  };
  match(0, old.length, 0, now.length);

  const moved = new Map<number, number>();
  const taken = new Set(kept.values());
  const isFree = (row: number, newRow: number): boolean => !kept.has(row) && !moved.has(row) && !taken.has(newRow);
  const pasted = pairsOfUniqueLines(
    rowsBetween(0, old.length).filter((row) => !kept.has(row)), old,
    rowsBetween(0, now.length).filter((row) => !taken.has(row)), now,
  );
  for (const [row, newRow] of pasted) {
    if (!TELLING.test(old[row]!)) continue;
    // The lines around it, which say less by themselves, came along.
    for (const step of [-1, 1]) {
      for (let at = step < 0 ? row : row + 1, to = step < 0 ? newRow : newRow + 1; isFree(at, to) && old[at] !== undefined && old[at] === now[to]; at += step, to += step) {
        moved.set(at, to);
        taken.add(to);
      }
    }
  }
  return { kept, moved };
}

const comparisons = new WeakMap<FileText, WeakMap<FileText, Comparison>>();

function comparisonOf(before: FileText, after: FileText): Comparison {
  let known = comparisons.get(before);
  if (!known) comparisons.set(before, known = new WeakMap());
  let comparison = known.get(after);
  if (!comparison) known.set(after, comparison = compare(before, after));
  return comparison;
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

function placesOf(name: string, isTag: boolean, text: FileText, rows: readonly number[]): Place[] {
  const word = new RegExp(`${isTag ? "<" : "(?<![\\w.$<-])"}${name.replace(/[.$]/g, "\\$&")}(?![\\w.$-])`, "g");
  return rows.flatMap((row) => Array.from(text[row]!.matchAll(word), ({ index }) => ({ line: row + 1, column: index + (isTag ? 2 : 1) })));
}

/** Where a place in one version of a file is in another, or null when that cannot be told. */
export function findPlace(before: FileText, after: FileText, { line, column }: Place): (Place & { readonly unchanged: boolean }) | null {
  const row = line - 1;
  const text = before[row];
  if (text === undefined) return null;
  const { kept, moved } = comparisonOf(before, after);
  const newRow = kept.get(row) ?? moved.get(row);
  if (newRow !== undefined) return { line: newRow + 1, column: column + indentOf(after[newRow]!) - indentOf(text), unchanged: true };

  // The line itself was rewritten. It has to be between the same neighbours, with nothing there to confuse it with.
  const name = /^[\w.$-]+/.exec(text.slice(column - 1))?.[0];
  if (!name) return null;
  let above = row;
  while (above >= 0 && !kept.has(above)) above--;
  let below = row;
  while (below < before.length && !kept.has(below)) below++;
  const isTag = text[column - 2] === "<";
  const pasted = new Set(moved.values());
  const here = placesOf(name, isTag, before, rowsBetween(above + 1, below).filter((at) => !moved.has(at)));
  const there = placesOf(name, isTag, after, rowsBetween(
    above < 0 ? 0 : kept.get(above)! + 1,
    below < before.length ? kept.get(below)! : after.length,
  ).filter((at) => !pasted.has(at)));
  const found = here.length === there.length ? there[here.findIndex((place) => place.line === line && place.column === column)] : undefined;
  return found ? { ...found, unchanged: false } : null;
}

export function fileOf(position: string): string {
  return position.replace(/:\d+:\d+$/, "");
}

/** Where the code at `position`, written as `file:line:column`, is now. Null when it is gone. */
export function movedPosition(position: string, { before, after, seen }: CodeChange): string | null {
  const [, line, column] = /:(\d+):(\d+)$/.exec(position) ?? [];
  const found = findPlace(before, after, { line: Number(line), column: Number(column) });
  const destination = found && `${fileOf(position)}:${found.line}:${found.column}`;
  // An element is no proof while its line is still there: an app reuses elements for other code.
  return found?.unchanged ? destination : seen?.get(position) ?? destination;
}
