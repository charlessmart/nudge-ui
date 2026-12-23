export interface StackFrame {
  readonly name: string;
  readonly url: string;
  /** Both count from 1. */
  readonly line: number;
  readonly column: number;
}

/** Null when React stopped recording: past 10,000 elements a second it hands every element the same empty trace. */
export type ElementStack = readonly StackFrame[] | null;

const FRAME = /^\s*at (?:(.*?) \()?((?:https?|file|about|rsc|webpack-internal|turbopack|blob|chrome-extension):.*?):(\d+):(\d+)\)?$/;
const REACT_BOTTOM = /react[-_]stack[-_]bottom[-_]frame/;
const MAX_CACHED = 5_000;

const parsed = new Map<string, ElementStack>();

/** Chrome shows server code as `about://React/Server/<encoded address>?<number>`. */
function frameUrl(url: string): string {
  const server = /^(?:about|rsc):\/\/React\/[^/]*\/(.*?)(?:\?\d+)?$/.exec(url);
  if (!server?.[1]) return url;
  try {
    return decodeURI(server[1]);
  } catch {
    return server[1];
  }
}

function functionName(name: string): string {
  return name.replace(/^(?:async |new )/, "").replace(/ \[as .*$/, "").replace(/^.*\./, "");
}

function parse(stack: string): ElementStack {
  if (/^\s*at UnknownOwner\b/m.test(stack)) return null;
  const lines = stack.split("\n");
  // React's own creator function is always on top of a trace it took for this purpose.
  const first = lines[0]?.includes("react-stack-top-frame") ? 2 : 0;
  const frames: StackFrame[] = [];
  for (const line of lines.slice(first)) {
    if (REACT_BOTTOM.test(line)) break;
    if (line.includes("(eval at ")) continue;
    const match = FRAME.exec(line);
    if (!match) continue;
    frames.push({
      name: functionName(match[1] ?? ""),
      url: frameUrl(match[2]!),
      line: Number(match[3]),
      column: Number(match[4]),
    });
  }
  return frames;
}

export function stackFrames(stack: unknown): ElementStack {
  const trace = typeof stack === "object" && stack !== null && "stack" in stack ? stack.stack : stack;
  if (Array.isArray(trace)) return serverFrames(trace);
  if (typeof trace !== "string") return [];
  const known = parsed.get(trace);
  if (known !== undefined) return known;
  if (parsed.size >= MAX_CACHED) parsed.clear();
  const frames = parse(trace);
  parsed.set(trace, frames);
  return frames;
}

/** Server components also carry their trace as `[name, url, line, column, …]` rows. */
function serverFrames(rows: readonly unknown[]): readonly StackFrame[] {
  const frames: StackFrame[] = [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const [name, url, line, column]: readonly unknown[] = row;
    if (typeof url !== "string" || !url || typeof line !== "number" || typeof column !== "number") continue;
    frames.push({ name: typeof name === "string" ? functionName(name) : "", url: frameUrl(url), line, column });
  }
  return frames;
}
