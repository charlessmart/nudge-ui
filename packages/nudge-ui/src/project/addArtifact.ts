import { existsSync, statSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { isHtmlArtifactId, isHtmlArtifactMetadata, type HtmlArtifactMetadata } from "../transport/artifacts.ts";
import { createArtifactId } from "../inspector/iterations/artifactId.ts";

export const ADD_USAGE = `Usage: nudge-ui add [file.html] [--title <title>] [--size <width>x<height>] [--route </path>] [--root <dir>]

Adds a standalone HTML page to the Nudge Canvas. The page goes to
.nudge/artifacts/<name>-<id>/ and appears on the Canvas of an open editor
within a few seconds. A file already inside the project's .nudge folder is
moved there; any other file is copied. Without a file, the HTML is read from
standard input.

  --title  Frame title. Defaults to the page's <title>, then the file name.
  --size   Frame size in CSS pixels. Defaults to 1440x900.
  --route  The app page this design is for, such as /pricing. Defaults to /.
  --root   Project folder. Defaults to the nearest folder, from the file (or
           here) up, that has a .nudge folder, then the nearest with a
           package.json.

Edit the printed document.html afterwards: open frames reload when it changes.`;

const DEFAULT_VIEWPORT = { width: 1440, height: 900 } as const;
const MAX_BYTES = 12 * 1024 * 1024;

export interface AddCommandOptions {
  /** `null` reads standard input. */
  readonly file: string | null;
  readonly title: string | null;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly route: string;
  readonly root: string | null;
}

export function parseAddArguments(args: readonly string[], currentDirectory = process.cwd()): AddCommandOptions {
  if (args[0] !== "add") throw new Error(ADD_USAGE);
  let file: string | null = null;
  let source: "none" | "file" | "stdin" = "none";
  let title: string | null = null;
  let viewport: AddCommandOptions["viewport"] = DEFAULT_VIEWPORT;
  let route = "/";
  let root: string | null = null;
  for (let index = 1; index < args.length; index += 1) {
    const argument = args[index]!;
    const [flag, inline] = argument.startsWith("--") && argument.includes("=")
      ? [argument.slice(0, argument.indexOf("=")), argument.slice(argument.indexOf("=") + 1)]
      : [argument, undefined];
    const value = (): string => {
      const next = inline ?? args[++index];
      if (next === undefined || next === "") throw new Error(`${flag} requires a value.`);
      return next;
    };
    if (flag === "--title") title = value();
    else if (flag === "--size") viewport = parseSize(value());
    else if (flag === "--route") route = parseRoute(value());
    else if (flag === "--root") root = resolve(currentDirectory, value());
    else if (flag === "--help" || flag === "-h") throw new Error(ADD_USAGE);
    else if (argument !== "-" && argument.startsWith("-")) throw new Error(`Unknown option: ${argument}\n\n${ADD_USAGE}`);
    else if (source !== "none") throw new Error(`Unexpected argument: ${argument}`);
    else if (argument === "-") source = "stdin";
    else {
      source = "file";
      file = resolve(currentDirectory, argument);
    }
  }
  return { file, title, viewport, route, root };
}

function parseSize(value: string): AddCommandOptions["viewport"] {
  const match = /^(\d+)x(\d+)$/i.exec(value);
  const width = Number(match?.[1]);
  const height = Number(match?.[2]);
  if (!match || width < 1 || height < 1 || width > 10_000 || height > 100_000) {
    throw new Error(`--size takes <width>x<height> in CSS pixels, such as 1440x900; received ${value}.`);
  }
  return { width, height };
}

/** The longest title and route the host's artifact listing accepts. */
const MAX_TITLE_LENGTH = 511;
const MAX_ROUTE_LENGTH = 4095;

function parseRoute(value: string): string {
  if (/^https?:\/\//i.test(value)) {
    const url = new URL(value);
    return `${url.pathname}${url.search}`;
  }
  if (!value.startsWith("/")) throw new Error(`--route takes a path on your app, such as /pricing; received ${value}.`);
  if (value.length > MAX_ROUTE_LENGTH) throw new Error(`--route is longer than ${MAX_ROUTE_LENGTH} characters.`);
  return value;
}

/** The nearest folder that already holds `.nudge`, so a frame lands beside the others; otherwise the nearest package. */
export function findProjectRoot(start: string): string {
  const candidates: string[] = [];
  for (let directory = resolve(start); ; directory = dirname(directory)) {
    candidates.push(directory);
    if (dirname(directory) === directory) break;
  }
  const isDirectory = (path: string): boolean => existsSync(path) && statSync(path).isDirectory();
  return candidates.find((directory) => isDirectory(join(directory, ".nudge")))
    ?? candidates.find((directory) => existsSync(join(directory, "package.json")))
    ?? resolve(start);
}

function documentTitle(html: string): string | null {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const text = match?.[1]
    ?.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'")
    .replace(/\s+/g, " ").trim();
  return text || null;
}

export interface AddedArtifact {
  readonly metadata: HtmlArtifactMetadata;
  readonly directory: string;
  readonly document: string;
}

/** Writes one artifact folder in the shape the hosts list, renaming it into place so a listing never sees half of it. */
export async function addHtmlArtifact(input: {
  readonly root: string;
  readonly html: string;
  readonly title: string;
  readonly viewport: AddCommandOptions["viewport"];
  readonly route: string;
  readonly now?: number;
}): Promise<AddedArtifact> {
  if (input.html.trim().length === 0) throw new Error("The HTML is empty.");
  if (Buffer.byteLength(input.html) > MAX_BYTES) throw new Error("The HTML is larger than 12 MB.");
  const artifacts = join(input.root, ".nudge", "artifacts");
  await mkdir(artifacts, { recursive: true });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const id = createArtifactId(input.title);
    if (!isHtmlArtifactId(id)) throw new Error(`Could not make a folder name from ${JSON.stringify(input.title)}.`);
    const directory = join(artifacts, id);
    if (existsSync(directory)) continue;
    const metadata: HtmlArtifactMetadata = {
      id,
      sourceUrl: input.route,
      title: input.title.slice(0, MAX_TITLE_LENGTH),
      capturedAt: input.now ?? Date.now(),
      viewport: input.viewport,
    };
    // The listing skips metadata it cannot read, so a folder written past these checks would never appear.
    if (!isHtmlArtifactMetadata(metadata)) throw new Error("The title, route or size cannot be saved as a Nudge page.");
    const temporary = join(artifacts, `.${id}.create-${process.pid}`);
    await mkdir(temporary);
    try {
      await Promise.all([
        writeFile(join(temporary, "document.html"), input.html),
        writeFile(join(temporary, "preview.html"), input.html),
        writeFile(join(temporary, "metadata.json"), `${JSON.stringify(metadata, null, 2)}\n`),
      ]);
      await rename(temporary, directory);
    } catch (error) {
      await rm(temporary, { recursive: true, force: true });
      throw error;
    }
    return { metadata, directory, document: join(directory, "document.html") };
  }
  throw new Error("Could not find a free artifact folder name; try again.");
}

function isInside(directory: string, file: string): boolean {
  const path = relative(directory, file);
  return path !== "" && !path.startsWith("..") && !isAbsolute(path);
}

async function readStandardInput(): Promise<string> {
  if (process.stdin.isTTY) throw new Error(`Give an HTML file or pipe HTML in.\n\n${ADD_USAGE}`);
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

export async function runAddCommand(options: AddCommandOptions, currentDirectory = process.cwd()): Promise<AddedArtifact> {
  const html = options.file ? await readFile(options.file, "utf8") : await readStandardInput();
  const fallback = options.file ? basename(options.file, extname(options.file)) : "Untitled frame";
  const title = options.title ?? documentTitle(html) ?? fallback;
  // Searching from the file finds the app that owns a draft such as apps/web/.nudge/pricing.html from anywhere.
  const root = options.root ?? findProjectRoot(options.file ? dirname(options.file) : currentDirectory);
  const added = await addHtmlArtifact({ root, html, title, viewport: options.viewport, route: options.route });
  // A draft written inside .nudge is the page itself, so it moves instead of leaving a second copy behind.
  if (options.file && isInside(join(root, ".nudge"), options.file) && !isInside(join(root, ".nudge", "artifacts"), options.file)) {
    await rm(options.file, { force: true });
  }
  console.log(`Added “${added.metadata.title}” (${added.metadata.id}).
Edit ${added.document}
It appears on the Canvas of an open Nudge editor within a few seconds.`);
  return added;
}
