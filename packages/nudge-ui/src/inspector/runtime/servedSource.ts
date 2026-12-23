import { TraceMap, traceSegment, type EncodedSourceMap } from "@jridgewell/trace-mapping";
import { findPlace } from "./codeVersions.ts";
import type { DebugSource } from "./reactFiberTree.ts";
import type { StackFrame } from "./reactStackFrames.ts";

/** A path below the project folder, or an absolute one that still has to be made relative to it. */
export interface SourcePath {
  readonly path: string;
  readonly absolute: boolean;
}

export interface SourcePlace {
  readonly file: SourcePath;
  readonly lines: readonly string[] | null;
  /** Counts from 1. */
  readonly line: number;
  /** Counts from 0. */
  readonly column: number;
  /** Where to ask for the newest version of this file, or null when the page has it already. */
  readonly origin: ScriptAddress | null;
}

interface ScriptAddress {
  readonly url: string;
  /** What relative paths in its map start from. */
  readonly base: string;
  readonly isMap: boolean;
}

/** A promise means a file is still loading: ask again once it settles. It never rejects. */
export type Lookup = SourcePlace | "package" | null | Promise<void>;

export type FetchText = (url: string) => Promise<string>;

export interface ServedSources {
  locateFrame(frame: StackFrame, witness: object | null): Lookup;
  locateSource(source: DebugSource, witness: object | null): Lookup;
  /** Where a place in an older version of its file is now. */
  followEdits(place: SourcePlace, witness: object | null): Lookup;
  projectPath(file: SourcePath): string | Promise<void>;
  learnProjectRoot(url: string): void;
  knowsProjectRoot(): boolean;
}

interface MapFile {
  readonly path: SourcePath;
  readonly content: string | null;
  lines: readonly string[] | null;
  readonly isPackage: boolean;
}

interface ServedMap extends EncodedSourceMap {
  /** The name Chrome used before `ignoreList` was standard. */
  readonly x_google_ignoreList?: readonly number[];
}

interface MapSection {
  readonly line: number;
  readonly column: number;
  readonly map: ServedMap;
  tracer: TraceMap | null;
  files: MapFile[] | null;
}

interface SourceMapInput extends ServedMap {
  readonly sections?: readonly { readonly offset: { readonly line: number; readonly column: number }; readonly map: SourceMapInput }[];
}

interface Script {
  readonly sections: readonly MapSection[];
  /** Kept only when there is no map, because then the served text is the source. */
  readonly plainLines: readonly string[] | null;
  /** React 18's `line:column` marks, each at the call that carries it. */
  readonly marks: ReadonlyMap<string, readonly [line: number, column: number]>;
  readonly viteModule: boolean;
  readonly modulePath: string | null;
  readonly address: ScriptAddress;
}

interface Entry {
  script: Script | null;
  loading: Promise<void> | null;
  readonly witnesses: WeakSet<object>;
  loadedAt: number;
}

const MAX_SCRIPTS = 400;
/** One page load brings many new witnesses at once, and they do not each need the file again. */
const STILL_LATEST_MS = 1_000;
/** One hot update can load a module several times, each a few milliseconds later than the last. */
const SAME_UPDATE_MS = 100;
const PACKAGE_PATH = /(?:^|\/)node_modules\/|\/\.vite\/|\/next\/dist\/|^\/@(?:id|vite|react-refresh)\b|^(?:node|virtual|chrome-extension):|\0|(?:^|\/)webpack\/(?:runtime|bootstrap)|^\[(?:next|turbopack|externals)/;
const LOCAL_HOST = /^(?:localhost|127\.|0\.0\.0\.0|\[::1\]|192\.168\.|10\.)|\.(?:localhost|local|test)$/;
const REACT_18_MARK = /jsxDEV\w*\)?\(|lineNumber:\s*(\d+),\s*columnNumber:\s*(\d+)/g;

export function isPackagePath(path: string): boolean {
  return PACKAGE_PATH.test(path);
}

/** Turbopack names a hot-updated module after its chunk, but the text at that address is still the whole chunk. */
export function isHotNextModule(url: string): boolean {
  return /\/_next\/[^?]*\?id=/.test(url);
}

/** Whether an element can come from here: a tag, or a call such as `createElement(` or `renderIcon(`. */
function createsElement(place: SourcePlace): boolean {
  if (!place.lines) return true;
  return /^(?:<|[\w$.]+(?:<[^()]*>)?\()/.test(place.lines[place.line - 1]?.slice(place.column) ?? "");
}

function decodePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function absolutePath(path: string): SourcePath {
  // `/C:/work` and `C:\work` both become `C:/work`.
  return { path: path.replaceAll("\\", "/").replace(/^\/(?=[A-Za-z]:\/)/, ""), absolute: true };
}

function servedPath(pathname: string): SourcePath {
  return pathname.startsWith("/@fs/") ? absolutePath(pathname.slice(4)) : { path: pathname.replace(/^\//, ""), absolute: false };
}

function baseName(path: string): string {
  return path.replace(/[?#].*$/, "").replace(/^.*[\\/]/, "");
}

function readUrl(url: string, base?: string): URL | null {
  return URL.canParse(url, base) ? new URL(url, base) : null;
}

function relativePath(root: string, path: string): string {
  const from = root.split("/");
  const to = path.split("/");
  let shared = 0;
  while (shared < from.length && from[shared] === to[shared]) shared++;
  return [...from.slice(shared).map(() => ".."), ...to.slice(shared)].join("/");
}

function sourcePath(source: string, base: string, modulePath: string | null, onlySource: boolean): SourcePath {
  // Next names a file by its place in the project, whatever its map says.
  const inWebpack = /^webpack-internal:\/\/\/(?:\([^)]*\)\/)?(?:\.\/)?(.*)$/.exec(base);
  if (inWebpack?.[1] && onlySource) return { path: inWebpack[1], absolute: false };
  if (source.startsWith("file://")) return absolutePath(decodePath(source.slice(7)));
  if (source.startsWith("turbopack://")) return { path: decodePath(source.replace(/^turbopack:\/\/\/?(?:\[project\]\/)?/, "")), absolute: false };
  if (source.startsWith("webpack://")) return { path: decodePath(source.replace(/^webpack:\/\/[^/]*\//, "").replace(/^\.\//, "").replace(/\?.*$/, "")), absolute: false };
  const script = readUrl(base);
  if (script && onlySource && baseName(source) === baseName(decodePath(script.pathname))) {
    return servedPath(modulePath ?? decodePath(script.pathname));
  }
  if (/^(?:\/|[A-Za-z]:[\\/])/.test(source)) return absolutePath(source);
  const resolved = readUrl(source, base);
  return resolved ? servedPath(decodePath(resolved.pathname)) : { path: source, absolute: false };
}

function flatten(map: SourceMapInput, line: number, column: number, sections: MapSection[]): MapSection[] {
  if (map.sections) {
    for (const { offset, map: inner } of map.sections) {
      flatten(inner, line + offset.line, offset.line === 0 ? column + offset.column : offset.column, sections);
    }
  } else if (typeof map.mappings === "string") {
    sections.push({ line, column, map, tracer: null, files: null });
  }
  return sections;
}

function decodeDataUrl(url: string): string {
  const comma = url.indexOf(",");
  const body = url.slice(comma + 1);
  if (!url.slice(0, comma).endsWith(";base64")) return decodeURIComponent(body);
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return new TextDecoder().decode(bytes);
}

function mapLink(code: string): string | null {
  const at = code.lastIndexOf("sourceMappingURL=");
  if (at < 3 || !/^(?:\/\/|\/\*)[#@] $/.test(code.slice(at - 4, at))) return null;
  return /^[^\s*]+/.exec(code.slice(at + "sourceMappingURL=".length))?.[0] ?? null;
}

function parseMap(json: string): SourceMapInput {
  // Some servers put a line before the JSON so it cannot be run as a script.
  return JSON.parse(json.startsWith(")]}") ? json.slice(json.indexOf("\n")) : json);
}

function readMarks(code: string): Script["marks"] {
  const marks = new Map<string, readonly [number, number]>();
  if (!code.includes("columnNumber:")) return marks;
  const open: number[] = [];
  const lineStarts = [0];
  for (let at = code.indexOf("\n"); at >= 0; at = code.indexOf("\n", at + 1)) lineStarts.push(at + 1);
  for (const match of code.matchAll(REACT_18_MARK)) {
    if (!match[1]) {
      open.push(match.index);
      continue;
    }
    const at = open.pop();
    if (at === undefined) continue;
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (lineStarts[middle]! <= at) low = middle;
      else high = middle - 1;
    }
    marks.set(`${match[1]}:${match[2]}`, [low + 1, at - lineStarts[low]!]);
  }
  return marks;
}

function defaultFetchText(): FetchText {
  const request = globalThis.fetch;
  return async (url) => {
    const response = await request.call(globalThis, url, { cache: "no-cache" });
    if (!response.ok) throw new Error(`${response.status}`);
    return response.text();
  };
}

export function createServedSources(fetchText: FetchText = defaultFetchText()): ServedSources {
  const entries = new Map<string, Entry>();
  const sensible = new Map<string, SourcePlace>();
  const moduleUrls = new Map<string, string>();
  let projectRoot: string | null = null;
  /** The address of Next's build folder on the server's disk. */
  let nextOutput: string | null = null;
  let viteProject: boolean | null = null;
  let nextProject: boolean | null = null;
  let rootSearch: Promise<void> | null = null;
  let rootSearched = false;

  async function load(address: ScriptAddress, latest: boolean): Promise<Script | null> {
    const { url, base, isMap } = address;
    const code = await fetchText(url);
    if (isMap) return { sections: flatten(parseMap(code), 0, 0, []), plainLines: null, marks: new Map(), viteModule: false, modulePath: null, address };
    const modulePath = /createHotContext\("([^"]+)"\)/.exec(code)?.[1] ?? null;
    if (modulePath && !modulePath.startsWith("/@fs/")) learnViteRoot(code, modulePath);
    if (!latest && isReplaced(url)) return null;
    const link = mapLink(code);
    const inline = link?.startsWith("data:") ?? false;
    const mapUrl = link && !inline ? readUrl(link, base)?.href : null;
    const map = link && inline ? decodeDataUrl(link) : mapUrl ? await fetchText(mapUrl) : null;
    return {
      sections: map ? flatten(parseMap(map), 0, 0, []) : [],
      plainLines: link ? null : code.split("\n"),
      marks: readMarks(code),
      viteModule: modulePath !== null || code.includes("/@vite/client"),
      modulePath,
      address,
    };
  }

  /** After a hot update the server no longer has the text behind the older address, only the new one. */
  function isReplaced(url: string): boolean {
    const own = new URL(url);
    const version = Number(own.searchParams.get("t"));
    return loadedModules().some((other) => other.pathname === own.pathname && Number(other.searchParams.get("t")) > version + SAME_UPDATE_MS);
  }

  /** With a witness the text can change behind its address: something not seen before means it may have. */
  function script(address: ScriptAddress, witness: object | null | undefined): Script | null | Promise<void> {
    const latest = witness !== undefined;
    const key = `${latest ? "latest" : "loaded"} ${address.url}`;
    let entry = entries.get(key);
    if (entry && (!witness || entry.witnesses.has(witness))) return entry.loading ?? entry.script;
    if (entry && witness && (entry.loading || performance.now() - entry.loadedAt < STILL_LATEST_MS)) {
      entry.witnesses.add(witness);
      return entry.loading ?? entry.script;
    }
    if (entries.size >= MAX_SCRIPTS) entries.delete(entries.keys().next().value!);
    entry = { script: null, loading: null, witnesses: entry?.witnesses ?? new WeakSet(), loadedAt: 0 };
    if (witness) entry.witnesses.add(witness);
    entries.set(key, entry);
    const target = entry;
    target.loading = load(address, latest).then(
      (loaded) => { target.script = loaded; },
      () => undefined,
    ).then(() => {
      target.loading = null;
      target.loadedAt = performance.now();
    });
    return target.loading;
  }

  function sectionFiles(section: MapSection, { modulePath, address: { base } }: Script): MapFile[] {
    if (section.files) return section.files;
    const { sources, sourcesContent, sourceRoot, ignoreList, x_google_ignoreList: legacyIgnoreList } = section.map;
    const ignored = ignoreList ?? legacyIgnoreList;
    section.files = sources.map((source, index) => {
      const path = sourcePath(`${sourceRoot && source ? sourceRoot.replace(/\/?$/, "/") : ""}${source ?? ""}`, base, modulePath, sources.length === 1);
      return {
        path,
        content: sourcesContent?.[index] ?? null,
        lines: null,
        isPackage: !source || isPackagePath(path.path) || (ignored?.includes(index) ?? false),
      };
    });
    return section.files;
  }

  function fileLines(file: MapFile): readonly string[] | null {
    return file.lines ??= file.content?.split(/\r?\n/) ?? null;
  }

  function trace(served: Script, line: number, column: number): SourcePlace | "package" | null {
    const row = line - 1;
    let section: MapSection | undefined;
    let low = 0;
    let high = served.sections.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const candidate = served.sections[middle]!;
      if (candidate.line < row || (candidate.line === row && candidate.column <= column)) {
        section = candidate;
        low = middle + 1;
      } else high = middle - 1;
    }
    if (!section) return null;
    const files = sectionFiles(section, served);
    if (files.length > 0 && files.every((file) => file.isPackage)) return "package";
    section.tracer ??= new TraceMap(section.map);
    const segment = traceSegment(section.tracer, row - section.line, row === section.line ? column - section.column : column);
    if (!segment || segment.length === 1) return null;
    const file = files[segment[1]];
    if (!file) return null;
    if (file.isPackage) return "package";
    return {
      file: file.path,
      lines: fileLines(file),
      line: segment[2] + 1,
      column: segment[3],
      origin: served.address,
    };
  }

  function plainPlace(served: Script, url: string, line: number, column: number): SourcePlace | null {
    const { pathname } = new URL(url);
    const text = served.plainLines?.[line - 1];
    // Compiled code without a map: its lines are not the user's lines.
    if (text === undefined || !/\.m?js$|\/$|\.html?$/.test(pathname) || /@__PURE__|jsxs?(?:DEV)?\)?\(/.test(text)) return null;
    return { file: servedPath(decodePath(pathname)), lines: served.plainLines, line, column, origin: null };
  }

  /**
   * Next runs code the page cannot fetch, but its dev server gives the map. Always the newest map, though,
   * while the server or page may still run older code, so a place that makes no sense gives way to the last that did.
   */
  function locateInNext(url: string, frame: StackFrame, witness: object | null): Lookup {
    const address = new URL(`/__nextjs_source-map?filename=${encodeURIComponent(url)}`, location.origin).href;
    const served = script({ url: address, base: url, isMap: true }, witness);
    if (served instanceof Promise) return served;
    const place = served && trace(served, frame.line, frame.column - 1);
    if (place === "package") return place;
    const key = `${url}:${frame.line}:${frame.column}`;
    if (place && createsElement(place)) {
      sensible.set(key, place);
      return place;
    }
    const before = sensible.get(key);
    return before ? followEdits(before, witness) : null;
  }

  function locateFrame(frame: StackFrame, witness: object | null): Lookup {
    const { url } = frame;
    if (!/^https?:/.test(url)) {
      if (isPackagePath(url.replace(/^file:\/\//, "").replace(/^webpack-internal:\/\/\/(?:\([^)]*\)\/)?/, ""))) return "package";
      learnProjectRoot(url);
      nextProject ??= loadedAddresses().some(({ pathname }) => pathname.includes("/_next/"));
      return nextProject ? locateInNext(url, frame, witness) : null;
    }
    const address = readUrl(url);
    if (!address) return null;
    const elsewhere = address.hostname !== location.hostname && !LOCAL_HOST.test(address.hostname);
    if (elsewhere || isPackagePath(decodePath(address.pathname)) || /^\?v=[0-9a-f]{8}$/.test(address.search)) return "package";
    const hotModule = isHotNextModule(url) ? /\/_next\/(.*)$/.exec(url)?.[1] : undefined;
    if (hotModule) return nextOutput ? locateInNext(`${nextOutput}/${hotModule}`, frame, witness) : null;
    const served = script({ url, base: url, isMap: false }, undefined);
    if (!served || served instanceof Promise) return served;
    const place = served.plainLines ? plainPlace(served, url, frame.line, frame.column - 1) : trace(served, frame.line, frame.column - 1);
    return place && place !== "package" && !createsElement(place) ? null : place;
  }

  function locateSource(source: DebugSource, witness: object | null): Lookup {
    const { fileName, lineNumber, columnNumber } = source;
    if (typeof fileName !== "string" || typeof lineNumber !== "number") return null;
    const file = absolutePath(fileName);
    if (isPackagePath(file.path)) return "package";
    const column = typeof columnNumber === "number" ? columnNumber : 1;
    if (viteProject !== false) {
      const url = moduleUrl(file.path);
      const served = script({ url, base: url, isMap: false }, witness);
      if (served instanceof Promise) return served;
      viteProject ??= served?.viteModule || loadedAddresses().some(({ pathname }) => pathname.endsWith("/@vite/client"));
      if (viteProject) {
        const mark = served?.marks.get(`${lineNumber}:${column}`);
        // Vite's own additions moved these numbers, so without the served text they point at the wrong line.
        return served && mark ? trace(served, mark[0], mark[1]) : null;
      }
    }
    return { file, lines: null, line: lineNumber, column: Math.max(0, column - 1), origin: null };
  }

  function moduleUrl(path: string): string {
    const known = moduleUrls.get(path);
    if (known) return known;
    if (projectRoot === null) {
      const loaded = loadedModules().find((address) => path.endsWith(decodePath(address.pathname)));
      if (loaded) projectRoot = path.slice(0, -decodePath(loaded.pathname).length);
    }
    const inside = projectRoot !== null && path.startsWith(`${projectRoot}/`);
    const pathname = inside ? path.slice(projectRoot!.length) : `/@fs/${path.replace(/^\//, "")}`;
    const url = new URL(encodeURI(pathname).replace(/[?#]/g, encodeURIComponent), location.origin).href;
    moduleUrls.set(path, url);
    return url;
  }

  function followEdits(place: SourcePlace, witness: object | null): Lookup {
    if (!place.origin || !place.lines) return place;
    const url = new URL(place.origin.url);
    // Vite adds this to tell versions apart; without it the server gives the newest.
    url.searchParams.delete("t");
    const newest = { ...place.origin, url: place.origin.isMap ? place.origin.url : url.href };
    const served = script(newest, witness);
    if (served instanceof Promise) return served;
    const now = served && newestLines(served, place.file);
    if (!now) return place;
    // One past the bracket is where the tag's name is, and both count from 1 there.
    const toName = place.lines[place.line - 1]?.[place.column] === "<" ? 2 : 1;
    const found = findPlace(place.lines, now, { line: place.line, column: place.column + toName });
    return found && { ...place, lines: now, line: found.line, column: found.column - toName };
  }

  function newestLines(served: Script, { path }: SourcePath): readonly string[] | null {
    for (const section of served.sections) {
      const file = sectionFiles(section, served).find((candidate) => candidate.path.path === path);
      if (file) return fileLines(file);
    }
    return null;
  }

  function loadedAddresses(): URL[] {
    const scripts = Array.from(document.querySelectorAll<HTMLScriptElement>("script[src]"), (element) => element.src);
    const resources = performance.getEntriesByType?.("resource").map((entry) => entry.name) ?? [];
    return [...scripts, ...resources]
      .map((name) => readUrl(name))
      .filter((address): address is URL => address !== null && address.origin === location.origin);
  }

  function loadedModules(): URL[] {
    return loadedAddresses().filter(({ pathname }) => /\.[cm]?[jt]sx?$/.test(pathname) && !pathname.startsWith("/@") && !isPackagePath(pathname));
  }

  /** Vite's served module names itself twice: from the project folder and, for React Refresh, in full. */
  function learnViteRoot(code: string, modulePath: string): void {
    if (projectRoot !== null) return;
    const escaped = modulePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const full = new RegExp(`"((?:[A-Za-z]:)?/(?!@fs/)[^"\\n]+?)${escaped}"`).exec(code);
    if (full?.[1]) projectRoot = full[1];
  }

  function learnProjectRoot(url: string): void {
    const [, output, root] = /^(file:\/\/(\/.*?)\/\.next(?:\/dev)?)\/server\//.exec(url) ?? [];
    if (!output || !root) return;
    nextOutput ??= output;
    projectRoot ??= absolutePath(decodePath(root)).path;
  }

  function projectPath(file: SourcePath): string | Promise<void> {
    if (!file.absolute) return file.path;
    if (projectRoot === null && !rootSearched) return rootSearch ??= searchProjectRoot();
    return projectRoot === null ? file.path : relativePath(projectRoot, file.path);
  }

  async function searchProjectRoot(): Promise<void> {
    try {
      for (const address of loadedModules().filter(({ pathname }) => /\.[jt]sx$/.test(pathname)).slice(0, 3)) {
        await script({ url: address.href, base: address.href, isMap: false }, undefined);
        if (projectRoot !== null) break;
      }
    } catch {
      // Without the project folder a path stays absolute.
    }
    rootSearched = true;
  }

  return { locateFrame, locateSource, followEdits, projectPath, learnProjectRoot, knowsProjectRoot: () => projectRoot !== null };
}
