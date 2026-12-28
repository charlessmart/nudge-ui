import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { NUDGE_UI_T3_PATH } from "../transport/routes.ts";
import { NO_T3, type T3Message, type T3Status } from "../transport/t3Code.ts";
import { isSameOriginRequest } from "./sameOrigin.ts";

const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 20_000;
const LISTED_CHATS = 15;

interface ListedThread {
  readonly threadId: string;
  readonly title: string;
  readonly status: string;
  readonly settled: boolean;
  readonly waitingForInput: boolean;
  readonly parentThreadId: string | null;
}

function t3Command(): string | null {
  const candidates = [process.env["T3CODE_CLI_PATH"], join(homedir(), ".t3/bin/t3"), join(homedir(), ".local/bin/t3")];
  return candidates.find((path) => path && existsSync(path)) ?? null;
}

function runT3(command: string, args: readonly string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], timeout: TIMEOUT_MS });
    let output = "";
    let errors = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { errors += chunk; });
    child.stdin.on("error", () => undefined);
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(output);
      else reject(new Error((errors || output).trim() || "T3 Code did not answer."));
    });
    child.stdin.end(input ?? "");
  });
}

function isListedThread(value: unknown): value is ListedThread {
  if (!value || typeof value !== "object") return false;
  const thread = value as ListedThread;
  return typeof thread.threadId === "string" && typeof thread.title === "string";
}

async function listThreads(command: string, root: string): Promise<readonly ListedThread[]> {
  const listed: unknown = JSON.parse(await runT3(command, ["thread", "list", "--project", root, "--json"]));
  return Array.isArray(listed) ? listed.filter(isListedThread) : [];
}

async function readStatus(root: string): Promise<T3Status> {
  const command = t3Command();
  if (!command) return NO_T3;
  let threads: readonly ListedThread[];
  // T3 Code is closed, or has no project here.
  try { threads = await listThreads(command, root); } catch { return NO_T3; }
  const startedBy = process.env["T3CODE_THREAD_ID"]?.trim() || null;
  return {
    available: true,
    startedBy: threads.some((thread) => thread.threadId === startedBy) ? startedBy : null,
    chats: threads
      .filter((thread) => thread.threadId === startedBy || (!thread.settled && !thread.parentThreadId))
      .slice(0, LISTED_CHATS)
      .map((thread) => ({ id: thread.threadId, title: thread.title, running: thread.status === "running" })),
  };
}

/** An error the person can act on. */
class SendError extends Error {}

async function sendMessage(root: string, { chatId, message }: T3Message): Promise<void> {
  const command = t3Command();
  if (!command) throw new SendError("T3 Code was not found on this machine.");
  const thread = (await listThreads(command, root)).find((candidate) => candidate.threadId === chatId);
  if (!thread) throw new SendError("That chat is no longer in this project. Choose another one.");
  // T3 Code would take the message as the answer to the agent's question.
  if (thread.waitingForInput) throw new SendError("The agent is waiting for an answer in that chat. Answer it first, then send again.");
  const place = `Sent from Nudge. The app I'm looking at runs from ${root}, so make the changes there.`;
  await runT3(command, ["thread", "send", chatId, "-"], `${message}\n\n${place}`);
}

function isLoopbackAddress(address: string): boolean {
  const plain = address.trim().replace(/^::ffff:/, "");
  return plain === "::1" || /^127(\.\d+){3}$/.test(plain);
}

function isLoopbackHost(host: string): boolean {
  try {
    const { hostname } = new URL(`http://${host.trim()}`);
    return hostname === "localhost" || hostname.endsWith(".localhost") || hostname === "[::1]" || isLoopbackAddress(hostname);
  } catch {
    return false;
  }
}

function listed(value: string | string[] | undefined): string[] {
  return (Array.isArray(value) ? value : [value ?? ""]).flatMap((entry) => entry.split(",")).filter((entry) => entry.trim());
}

/**
 * A message makes an agent run commands, so it may only come from this machine, and from the editor's own page.
 * The host check stops a web page whose name was pointed at this machine; the address check stops the local network,
 * also behind the Next.js server, which adds the sender's address to `X-Forwarded-For`.
 */
export function isLocalEditorRequest(request: IncomingMessage): boolean {
  const addresses = [request.socket.remoteAddress ?? "", ...listed(request.headers["x-forwarded-for"])];
  const hosts = [request.headers.host ?? "", ...listed(request.headers["x-forwarded-host"])];
  if (!addresses.every(isLoopbackAddress) || !hosts.every(isLoopbackHost)) return false;
  if (request.method !== "GET" && !request.headers.origin) return false;
  return isSameOriginRequest(request);
}

async function readMessage(request: IncomingMessage): Promise<T3Message | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += data.byteLength;
    if (size > MAX_BYTES) throw new SendError("The message is too large to send.");
    chunks.push(data);
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!value || typeof value !== "object") return null;
  const { chatId, message } = value as Partial<T3Message>;
  // An id that starts with a dash would be read as an option.
  if (typeof chatId !== "string" || !chatId || chatId.startsWith("-")) return null;
  return typeof message === "string" && message.trim() ? { chatId, message } : null;
}

function respond(response: ServerResponse, status: number, value: object): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(value));
}

/** Handles the reserved T3 Code route; false lets the host continue. */
export async function handleT3Request(request: IncomingMessage, response: ServerResponse, root: string): Promise<boolean> {
  const { pathname } = new URL(request.url ?? "/", "http://nudge-ui.local");
  if (pathname !== NUDGE_UI_T3_PATH) return false;
  if (request.method !== "GET" && request.method !== "POST") {
    respond(response, 405, { error: "Method Not Allowed" });
    return true;
  }
  if (!isLocalEditorRequest(request)) {
    respond(response, 403, { error: "Nudge only sends to T3 Code from the machine the app runs on." });
    return true;
  }
  if (request.method === "GET") {
    respond(response, 200, await readStatus(root));
    return true;
  }
  try {
    const message = await readMessage(request);
    if (!message) {
      respond(response, 400, { error: "The message is empty." });
      return true;
    }
    await sendMessage(root, message);
    respond(response, 200, {});
  } catch (error) {
    respond(response, 502, { error: error instanceof SendError ? error.message : "T3 Code could not take the message. Check that it is open, then try again." });
  }
  return true;
}
