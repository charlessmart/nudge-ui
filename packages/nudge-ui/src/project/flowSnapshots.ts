import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdir, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import {
  NUDGE_FLOWS_SNAPSHOT_DIRECTORY,
  isFlowId,
  parseFlowSnapshotMetadata,
  type FlowDefinition,
  type FlowSnapshotMetadata,
} from "../transport/flows.ts";
import { NUDGE_UI_FLOW_SNAPSHOTS_PATH } from "../transport/routes.ts";
import { injectStandaloneBootstrap } from "../hosts/static/html/bootstrap.ts";
import { isSameOriginRequest } from "./sameOrigin.ts";

const MAX_SNAPSHOT_BYTES = 12 * 1024 * 1024;

/** A snapshot is a picture of the page: links and forms stay put even if a guard in the capture missed one. */
const INERT_SNAPSHOT = `<script data-nudge-snapshot-guard>
document.addEventListener("submit", event => event.preventDefault(), true);
document.addEventListener("click", event => {
  if (event.target instanceof Element && event.target.closest("a")) event.preventDefault();
}, true);
</script>`;

const writes = new Map<string, Promise<unknown>>();

async function snapshotsDirectory(root: string, create: boolean): Promise<string> {
  const project = await realpath(root);
  const target = join(project, NUDGE_FLOWS_SNAPSHOT_DIRECTORY);
  if (create) await mkdir(target, { recursive: true });
  const actual = await realpath(target).catch(() => target);
  const pathFromRoot = relative(project, actual);
  if (pathFromRoot === ".." || pathFromRoot.startsWith(`..${sep}`) || isAbsolute(pathFromRoot)) {
    throw new Error("Flow snapshots must remain inside the project root");
  }
  return actual;
}

/** Metadata of every stored snapshot whose flow and state still exist. */
export async function readFlowSnapshots(root: string, flows: readonly FlowDefinition[]): Promise<FlowSnapshotMetadata[]> {
  let directory: string;
  try { directory = await snapshotsDirectory(root, false); } catch { return []; }
  const result: FlowSnapshotMetadata[] = [];
  await Promise.all(flows.map(async (flow) => {
    let names: string[];
    try { names = await readdir(join(directory, flow.id)); } catch { return; }
    const states = new Set(flow.states.map((state) => state.id));
    await Promise.all(names.filter((name) => name.endsWith(".json")).map(async (name) => {
      const stateId = name.slice(0, -".json".length);
      if (!states.has(stateId)) return;
      try {
        const metadata = parseFlowSnapshotMetadata(JSON.parse(await readFile(join(directory, flow.id, name), "utf8")));
        if (metadata && metadata.flowId === flow.id && metadata.stateId === stateId) result.push(metadata);
      } catch {
        // A snapshot mid-write or damaged is captured again.
      }
    }));
  }));
  return result.sort((left, right) => `${left.flowId}/${left.stateId}`.localeCompare(`${right.flowId}/${right.stateId}`));
}

interface SnapshotUpload {
  readonly html: string;
  readonly fields: Readonly<Record<string, string | number | boolean | object | null>>;
}

/** Reads a capture upload: a JSON object whose `html` is the document and whose other fields are its metadata. */
async function readUpload(request: IncomingMessage): Promise<SnapshotUpload | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += data.byteLength;
    if (size > MAX_SNAPSHOT_BYTES) throw new RangeError("Flow snapshot exceeds 12 MB");
    chunks.push(data);
  }
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const { html, ...fields } = Object.fromEntries(Object.entries(parsed));
  return typeof html === "string" && html.length > 0 ? { html, fields } : null;
}

function respond(response: ServerResponse, status: number, content: string, type = "text/plain; charset=utf-8"): void {
  response.writeHead(status, {
    "content-type": type,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(content);
}

async function writeAtomically(file: string, content: string): Promise<void> {
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content);
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

/**
 * Serves `GET <snapshots>/<flowId>/<stateId>` as an inspectable document and stores `PUT` captures from the browser.
 * A false return lets the host continue.
 */
export async function handleFlowSnapshotRequest(
  request: IncomingMessage,
  response: ServerResponse,
  root: string,
  transformHtml?: (html: string) => Promise<string>,
): Promise<boolean> {
  const pathname = new URL(request.url ?? "/", "http://nudge-ui.local").pathname;
  if (!pathname.startsWith(`${NUDGE_UI_FLOW_SNAPSHOTS_PATH}/`)) return false;
  const parts = pathname.slice(NUDGE_UI_FLOW_SNAPSHOTS_PATH.length + 1).split("/");
  const [flowId, stateId] = parts;
  if (parts.length !== 2 || !isFlowId(flowId) || !isFlowId(stateId)) {
    respond(response, 404, "Not Found");
    return true;
  }
  try {
    if (request.method === "GET" || request.method === "HEAD") {
      const directory = await snapshotsDirectory(root, false);
      const html = await readFile(join(directory, flowId, `${stateId}.html`), "utf8");
      const guarded = injectStandaloneBootstrap(html).html.replace(/<\/body>/i, `${INERT_SNAPSHOT}</body>`);
      const document = transformHtml ? await transformHtml(guarded) : guarded;
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        // The Canvas asks for each capture by its time, so a cached copy is never shown for a newer one.
        "cache-control": "no-cache",
        "x-content-type-options": "nosniff",
      });
      response.end(request.method === "HEAD" ? undefined : document);
      return true;
    }
    if (request.method !== "PUT") {
      respond(response, 405, "Method Not Allowed");
      return true;
    }
    if (!isSameOriginRequest(request)) {
      respond(response, 403, "Cross-origin snapshot writes are not allowed");
      return true;
    }
    const upload = await readUpload(request);
    const metadata = upload ? parseFlowSnapshotMetadata({ ...upload.fields, flowId, stateId, capturedAt: Date.now() }) : null;
    if (!upload || !metadata) {
      respond(response, 400, "Invalid flow snapshot");
      return true;
    }
    const html = upload.html;
    const directory = join(await snapshotsDirectory(root, true), flowId);
    await mkdir(directory, { recursive: true });
    const key = join(directory, stateId);
    const previous = writes.get(key) ?? Promise.resolve();
    const pending = previous.catch(() => undefined).then(async () => {
      // The document first: metadata that names a capture must never point at an older page.
      await writeAtomically(join(directory, `${stateId}.html`), html);
      await writeAtomically(join(directory, `${stateId}.json`), `${JSON.stringify(metadata)}\n`);
    });
    writes.set(key, pending);
    try { await pending; } finally { if (writes.get(key) === pending) writes.delete(key); }
    respond(response, 200, JSON.stringify(metadata), "application/json; charset=utf-8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") respond(response, 404, "Snapshot not found");
    else respond(response, error instanceof RangeError ? 413 : 400, error instanceof Error ? error.message : "Snapshot request failed");
  }
  return true;
}
