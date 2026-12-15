import { resolve } from "node:path";
import { createStandaloneServer, type StandaloneServer } from "./server.ts";
import { ADD_USAGE, parseAddArguments, runAddCommand } from "../../project/addArtifact.ts";

const USAGE = `Usage:
  nudge-ui serve [directory] [--port <port>] [--host <loopback>]
      Serve a folder of static HTML with the Nudge editor.
  nudge-ui add [file.html] [--title <title>] [--size <width>x<height>] [--route </path>]
      Add an HTML page to the Nudge Canvas. Run \`nudge-ui add --help\` for details.`;

export interface ServeCommandOptions {
  readonly rootDirectory: string;
  readonly host: "127.0.0.1" | "::1" | "localhost";
  readonly port: number;
}

export function parseServeArguments(
  args: readonly string[],
  currentDirectory = process.cwd(),
): ServeCommandOptions {
  if (args[0] !== "serve") {
    throw new Error("Usage: nudge-ui serve [directory] [--port <port>] [--host <loopback>]");
  }

  let directory = ".";
  let host: ServeCommandOptions["host"] = "127.0.0.1";
  let port = 4173;
  let directoryProvided = false;
  for (let index = 1; index < args.length; index += 1) {
    const argument = args[index]!;
    if (argument === "--port") {
      port = parsePort(args[++index]);
    } else if (argument.startsWith("--port=")) {
      port = parsePort(argument.slice("--port=".length));
    } else if (argument === "--host") {
      host = parseHost(args[++index]);
    } else if (argument.startsWith("--host=")) {
      host = parseHost(argument.slice("--host=".length));
    } else if (argument.startsWith("-")) {
      throw new Error(`Unknown option: ${argument}`);
    } else if (!directoryProvided) {
      directory = argument;
      directoryProvided = true;
    } else {
      throw new Error(`Unexpected argument: ${argument}`);
    }
  }

  return { rootDirectory: resolve(currentDirectory, directory), host, port };
}

export async function runServeCommand(options: ServeCommandOptions): Promise<void> {
  const server = createStandaloneServer(options);
  const address = await server.start();
  console.log(`Nudge UI serving ${server.rootDirectory} at ${address.url}`);
  await waitForTermination(server);
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  if (args[0] === "add") {
    let options;
    try {
      options = parseAddArguments(args);
    } catch (error) {
      // Help is reported by the parser, so `--title -h` stays a title.
      if (error instanceof Error && error.message === ADD_USAGE) {
        console.log(ADD_USAGE);
        return;
      }
      throw error;
    }
    await runAddCommand(options);
    return;
  }
  if (args[0] === undefined || args[0] === "--help" || args[0] === "-h" || args[0] === "help") {
    console.log(USAGE);
    return;
  }
  if (args[0] !== "serve") throw new Error(`Unknown command: ${args[0]}\n\n${USAGE}`);
  const options = parseServeArguments(args);
  await runServeCommand(options);
}

async function waitForTermination(server: StandaloneServer): Promise<void> {
  await new Promise<void>((resolveWait) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      void server.close().finally(resolveWait);
    };
    process.once("SIGINT", finish);
    process.once("SIGTERM", finish);
  });
}

function parsePort(value: string | undefined): number {
  if (!value) throw new Error("--port requires a value.");
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error(`Port must be an integer from 0 to 65535; received ${value}.`);
  }
  return port;
}

function parseHost(value: string | undefined): ServeCommandOptions["host"] {
  if (value === "127.0.0.1" || value === "::1" || value === "localhost") return value;
  throw new Error(`Host must be loopback (127.0.0.1, ::1, or localhost); received ${value ?? ""}.`);
}
