import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NUDGE_UI_T3_PATH } from "../transport/routes.ts";
import { handleT3Request, isLocalEditorRequest } from "./t3Code.ts";

let root: string;
let server: Server;
let port: number;

const THREADS = [
  { threadId: "a", title: "Header", status: "running", settled: false, waitingForInput: false, parentThreadId: null },
  { threadId: "b", title: "Asks something", status: "completed", settled: false, waitingForInput: true, parentThreadId: null },
  { threadId: "c", title: "Finished", status: "completed", settled: true, waitingForInput: false, parentThreadId: null },
  { threadId: "d", title: "Helper", status: "completed", settled: false, waitingForInput: false, parentThreadId: "a" },
];

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "nudge-t3-")));
  const cli = join(root, "t3");
  await writeFile(cli, `#!${process.execPath}
const fs = require("node:fs");
const [, , , action, ...rest] = process.argv;
if (action === "list") console.log(${JSON.stringify(JSON.stringify(THREADS))});
else fs.writeFileSync(${JSON.stringify(join(root, "sent.json"))}, JSON.stringify({ rest, input: fs.readFileSync(0, "utf8") }));
`);
  await chmod(cli, 0o755);
  vi.stubEnv("T3CODE_CLI_PATH", cli);
  vi.stubEnv("T3CODE_THREAD_ID", "a");
  server = createServer((request, response) => {
    void handleT3Request(request, response, root).then((handled) => { if (!handled) response.writeHead(404).end(); });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
});

function ask(method: string, headers: Record<string, string> = {}, body?: object): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest({ host: "127.0.0.1", port, path: NUDGE_UI_T3_PATH, method, headers }, (response) => {
      let text = "";
      response.on("data", (chunk: Buffer) => { text += chunk.toString("utf8"); });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body: JSON.parse(text) as Record<string, unknown> }));
    });
    outgoing.on("error", reject);
    outgoing.end(body ? JSON.stringify(body) : undefined);
  });
}

const own = (): Record<string, string> => ({ origin: `http://127.0.0.1:${port}` });
const sent = async (): Promise<{ rest: string[]; input: string } | null> =>
  readFile(join(root, "sent.json"), "utf8").then((text) => JSON.parse(text) as { rest: string[]; input: string }, () => null);

it("lists the open chats and the one that started the server", async () => {
  const { status, body } = await ask("GET");
  expect(status).toBe(200);
  expect(body).toEqual({
    available: true,
    startedBy: "a",
    chats: [{ id: "a", title: "Header", running: true }, { id: "b", title: "Asks something", running: false }],
  });
});

it("is unavailable when T3 Code does not know the project", async () => {
  await writeFile(process.env["T3CODE_CLI_PATH"]!, `#!${process.execPath}\nprocess.exit(1);\n`);
  expect((await ask("GET")).body).toEqual({ available: false, startedBy: null, chats: [] });
});

it("sends the message with the folder the app runs from", async () => {
  expect((await ask("POST", own(), { chatId: "a", message: "Make it \"bigger\"; $(rm)" })).status).toBe(200);
  const message = await sent();
  expect(message?.rest).toEqual(["a", "-"]);
  expect(message?.input).toContain("Make it \"bigger\"; $(rm)");
  expect(message?.input).toContain(root);
});

it("does not answer a question the agent asked", async () => {
  const { status, body } = await ask("POST", own(), { chatId: "b", message: "Make it bigger" });
  expect(status).toBe(502);
  expect(body["error"]).toContain("waiting for an answer");
  expect(await sent()).toBeNull();
});

it.each([
  ["another site", { origin: "https://example.com" }],
  ["no page at all", {}],
  ["a name pointed at this machine", { origin: "http://evil.test:1", host: "evil.test:1" }],
  ["the network, through the Next.js server", { origin: "http://localhost:3000", "x-forwarded-host": "localhost:3000", "x-forwarded-for": "192.168.1.20" }],
])("refuses a message from %s", async (_name, headers: Record<string, string>) => {
  expect((await ask("POST", headers, { chatId: "a", message: "hello" })).status).toBe(403);
  expect(await sent()).toBeNull();
});

it("refuses the local network, and accepts the Next.js server on this machine", () => {
  const request = (remoteAddress: string, headers: Record<string, string>): IncomingMessage =>
    ({ method: "POST", socket: { remoteAddress }, headers }) as unknown as IncomingMessage;
  expect(isLocalEditorRequest(request("192.168.1.20", { host: "localhost:1", origin: "http://localhost:1" }))).toBe(false);
  expect(isLocalEditorRequest(request("::ffff:127.0.0.1", {
    host: "127.0.0.1:4000", "x-forwarded-host": "localhost:3000", "x-forwarded-for": "::1", origin: "http://localhost:3000",
  }))).toBe(true);
});

it.each([{ chatId: "--base-dir", message: "x" }, { chatId: "a", message: "  " }, { chatId: "a" }])("refuses %j", async (body) => {
  expect((await ask("POST", own(), body)).status).toBe(400);
});
