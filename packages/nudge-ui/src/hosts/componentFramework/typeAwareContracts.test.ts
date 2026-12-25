import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ComponentContract } from "../../compiler/index.ts";
import { nudgeUi } from "../vite/index.ts";
import { selectTypeAwareRoots } from "./typeAwareContracts.ts";

const require = createRequire(import.meta.url);

interface TestPlugin {
  configResolved(config: { root: string; command: "serve" }): void;
  load(id: string): string | null | Promise<string | null>;
}

function write(root: string, path: string, content: string): string {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

describe("nudgeUi type-aware project contracts", () => {
  it("publishes imported-props components computed by the worker", async () => {
    const root = mkdtempSync(join(tmpdir(), "nudge-ui-type-aware-"));
    try {
      mkdirSync(join(root, "node_modules", "@types"), { recursive: true });
      for (const name of ["react", "react-dom"]) {
        symlinkSync(dirname(require.resolve(`@types/${name}/package.json`)), join(root, "node_modules", "@types", name), "dir");
      }
      write(root, "tsconfig.json", JSON.stringify({
        compilerOptions: { jsx: "react-jsx", module: "esnext", moduleResolution: "bundler", strict: true },
        include: ["src"],
      }));
      write(root, "src/types.ts", 'export type Tone = "calm" | "loud";\n');
      write(root, "src/Card.tsx", `
        import type { Tone } from "./types";
        export function Card({ tone = "calm" }: { tone?: Tone }) { return <p>{tone}</p>; }
        export function Local({ open = false }: { open?: boolean }) { return <p>{String(open)}</p>; }
      `);
      const [rawPlugin] = nudgeUi();
      const plugin = rawPlugin as unknown as TestPlugin;
      plugin.configResolved({ root, command: "serve" });

      const source = (await plugin.load("\0virtual:nudge-ui-components"))!;
      const catalog = JSON.parse(/^export const componentContracts = (.*);$/m.exec(source)![1]!) as ComponentContract[];
      expect(catalog.find((entry) => entry.componentId === "src/Card#Card")?.props).toContainEqual({
        name: "tone",
        control: "select",
        options: ["calm", "loud"],
        defaultValue: "calm",
        optional: true,
      });
      expect(catalog.find((entry) => entry.componentId === "src/Card#Local")?.props[0])
        .toMatchObject({ name: "open", defaultValue: false });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("selectTypeAwareRoots", () => {
  it("drops tests, stories and fixtures", () => {
    expect(selectTypeAwareRoots([
      "/p/src/Button.tsx",
      "/p/src/Button.test.tsx",
      "/p/src/Button.stories.tsx",
      "/p/fixtures/a/Page.tsx",
      "/p/src/__tests__/x.tsx",
    ], "/p").roots).toEqual(["/p/src/Button.tsx"]);
  });

  it("judges paths relative to the project root", () => {
    expect(selectTypeAwareRoots(["/home/fixtures/app/src/A.tsx"], "/home/fixtures/app").roots)
      .toEqual(["/home/fixtures/app/src/A.tsx"]);
  });

  it("keeps the shallowest files past the limit", () => {
    const selected = selectTypeAwareRoots(["/p/a/b/c/D.tsx", "/p/E.tsx", "/p/a/F.tsx"], "/p", 2);
    expect(selected).toEqual({ roots: ["/p/E.tsx", "/p/a/F.tsx"], truncated: true });
  });
});
