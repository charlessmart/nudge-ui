import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createServer, type Plugin } from "vite";
import { describe, expect, it, onTestFinished } from "vitest";
import { nudgeUi } from "./index.ts";

const HOT_RELOAD = "virtual:react-router/inject-hmr-runtime";
const ROOT = `import "./app.css";
import linked from "./linked.css?url";
export const links = () => [{ rel: "stylesheet", href: linked }];
export function Layout({ children }) {
  return <html><head><title>App</title></head><body>{children}<Scripts /></body></html>;
}`;

function appWithoutIndexHtml(): string {
  const root = mkdtempSync(join(tmpdir(), "nudge-ui-own-page-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "app"));
  writeFileSync(join(root, "app", "root.tsx"), ROOT);
  writeFileSync(join(root, "app", "badge.tsx"), "export function Badge({ label }: { label: string }) { return <em>{label}</em>; }");
  writeFileSync(join(root, "app", "app.css"), "body { margin: 0; }");
  writeFileSync(join(root, "app", "linked.css"), "main { color: teal; }");
  return root;
}

async function transformedRoot(command: "serve" | "build", options: Parameters<typeof nudgeUi>[0] = {}): Promise<string> {
  const plugin = nudgeUi(options)[0] as unknown as {
    configResolved(config: { root: string; command: string }): void;
    transform: { handler(this: unknown, code: string, id: string): Promise<{ code: string } | null> };
  };
  plugin.configResolved({ root: "/app", command });
  return (await plugin.transform.handler.call({ resolve: async () => null }, ROOT, "/app/root.tsx"))?.code ?? "";
}

describe("an app that draws its own page, as React Router's does", () => {
  it("loads Nudge from that page, ahead of React and once there is something to show", async () => {
    const code = await transformedRoot("serve");
    const order = ["<head", "data-nudge-ui-clock", "data-nudge-ui-head", "<title", "{children}", "<Scripts", "data-nudge-ui-client", "</body>"]
      .map((part) => code.indexOf(part));

    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(code).toContain('<script type="module" async data-nudge-ui-client=""');
  });

  it("leaves production, the demo and a switched-off Nudge out of it", async () => {
    expect(await transformedRoot("build")).toBe("");
    expect(await transformedRoot("serve", { enabled: false })).toBe("");
    expect(await transformedRoot("serve", { demo: true })).not.toContain("<script");
  });

  it("shows its components with the styles and the hot reload of that page", async () => {
    const router: Plugin = { name: "router", resolveId: (id) => id === HOT_RELOAD ? `\0${id}` : null };
    const vite = await createServer({
      root: appWithoutIndexHtml(),
      configFile: false,
      logLevel: "silent",
      server: { middlewareMode: true, ws: false, watch: null, preTransformRequests: false },
      plugins: [nudgeUi({ typeAwareComponents: false }), router],
    });
    onTestFinished(() => vite.close());
    const http = createHttpServer(vite.middlewares).listen(0, "127.0.0.1");
    onTestFinished(() => void http.close());
    await new Promise((resolve) => http.once("listening", resolve));

    const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/__nudge_ui__/components?component=app%2Fbadge%23Badge`;
    const html = await (await fetch(url)).text();
    expect(html.indexOf(HOT_RELOAD)).toBeGreaterThan(-1);
    expect(html.indexOf(HOT_RELOAD)).toBeLessThan(html.indexOf("virtual:nudge-ui-component-sheet"));

    const sheet = await vite.pluginContainer.load("\0virtual:nudge-ui-component-sheet?component=app%2Fbadge%23Badge") as string;
    expect(sheet).toContain('"app/badge#Badge"');
    expect([...sheet.matchAll(/^import "(.*)";$/gm)].map(([, file]) => basename(file!))).toEqual(["app.css", "linked.css"]);
  }, 20_000);
});
