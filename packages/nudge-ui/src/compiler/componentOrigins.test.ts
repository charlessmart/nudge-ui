import { describe, expect, it } from "vitest";
import { createComponentTracer, type ProjectModules } from "./componentOrigins.ts";
import { markModule } from "./reactIdentity.ts";

interface TestProject extends ProjectModules {
  readonly files: Record<string, string>;
  readonly reads: string[];
  readonly resolved: string[];
}

function project(files: Record<string, string>): TestProject {
  const reads: string[] = [];
  const resolved: string[] = [];
  return {
    files,
    reads,
    resolved,
    async resolve(specifier, importer) {
      resolved.push(specifier);
      if (specifier === "broken") throw new Error("cannot resolve");
      const path = specifier.startsWith("@/")
        ? `/app/src/${specifier.slice(2)}`
        : specifier.startsWith(".") ? new URL(specifier, `file://${importer}`).pathname : null;
      if (!path) return `/app/node_modules/${specifier}/index.js`;
      return [`${path}.tsx`, `${path}.ts`, `${path}/index.ts`].find((candidate) => candidate in files) ?? null;
    },
    stamp: (id) => files[id] ?? (id.includes("/node_modules/") ? "" : null),
    read(id) {
      reads.push(id);
      return files[id] ?? null;
    },
    isProjectSource: (id) => id.startsWith("/app/src/"),
    sourcePath: (id) => id.slice("/app/".length),
  };
}

async function idsIn(code: string, modules: ProjectModules, tracer = createComponentTracer()) {
  const marked = markModule(code, "/app/src/App.tsx", "/app", { instrumentComponents: true });
  return tracer.trace(marked!.imported, "/app/src/App.tsx", modules);
}

const BUTTON = "export function Button() { return <button />; }";

describe("component origins", () => {
  it("follows barrel files to the file that defines a component", async () => {
    const modules = project({
      "/app/src/ui/index.ts": [
        'export * from "./Card";',
        'export { Button as Action } from "./Button";',
        'export { default as Panel } from "./Panel";',
        'import Badge from "./Badge"; export { Badge };',
        'export * as Menu from "./menu";',
      ].join("\n"),
      "/app/src/ui/Button.tsx": BUTTON,
      "/app/src/ui/Card.tsx": 'export * from "./CardHeader"; export const Card = () => <div />;',
      "/app/src/ui/CardHeader.tsx": "export class CardHeader {}",
      "/app/src/ui/Panel.tsx": 'import { memo } from "react"; function Panel() { return null; } export default memo(Panel);',
      "/app/src/ui/Badge.tsx": "const Badge = () => null; export default Badge;",
      "/app/src/ui/menu.ts": 'export { MenuItem as Item } from "./MenuItem";',
      "/app/src/ui/MenuItem.tsx": "export const MenuItem = () => null;",
    });

    expect(await idsIn(`
      import { Action, Badge, Card, CardHeader, Menu, Panel } from "@/ui";
      export const App = () => <><Action /><Badge /><Card /><CardHeader /><Menu.Item /><Panel /></>;
    `, modules)).toEqual({
      Action: "src/ui/Button#Button",
      Badge: "src/ui/Badge#Badge",
      Card: "src/ui/Card#Card",
      CardHeader: "src/ui/CardHeader#CardHeader",
      "Menu.Item": "src/ui/MenuItem#MenuItem",
      Panel: "src/ui/Panel#Panel",
    });
  });

  it("stops at the project's own component when that is built on a package", async () => {
    const modules = project({
      "/app/src/ui/dialog.tsx": [
        'import * as Primitive from "@radix/dialog";',
        "export const Dialog = Primitive.Root;",
        "export const { Provider } = createDialog();",
      ].join("\n"),
    });
    expect(await idsIn(
      'import { Dialog, Provider } from "@/ui/dialog"; export const App = () => <Provider><Dialog /></Provider>;',
      modules,
    )).toEqual({ Dialog: "src/ui/dialog#Dialog", Provider: "src/ui/dialog#Provider" });
  });

  it("names the package a barrel file passes on", async () => {
    const modules = project({
      "/app/src/ui/index.ts": 'export { Tabs } from "@acme/ui"; export * from "@acme/icons"; export * from "./Button";',
      "/app/src/ui/Button.tsx": BUTTON,
    });
    expect(await idsIn(
      'import { Button, Search, Tabs } from "@/ui"; import { Card } from "@acme/ui"; export const App = () => <><Button /><Card /><Search /><Tabs.List /></>;',
      modules,
    )).toEqual({
      Button: "src/ui/Button#Button",
      Card: "@acme/ui#Card",
      Search: "@acme/icons#Search",
      "Tabs.List": "@acme/ui#Tabs.List",
    });
  });

  it("leaves out what it cannot follow", async () => {
    const modules = project({
      "/app/src/loop.ts": 'export * from "./loop"; export { Lost } from "./loop";',
      "/app/src/invalid.ts": "export const = ;",
    });
    expect(await idsIn(`
      import { Lost, Missing } from "./loop";
      import { Invalid } from "./invalid";
      import { Gone } from "./gone";
      import { Broken } from "broken";
      export const App = () => <><Broken /><Gone /><Invalid /><Lost /><Missing /></>;
    `, modules)).toEqual({});
  });

  it("reads each file behind a large barrel once, and again only after it changes", async () => {
    const names = Array.from({ length: 50 }, (_, index) => `Part${index}`);
    const modules = project({
      "/app/src/ui/index.ts": names.map((name) => `export * from "./${name}";`).join("\n"),
      ...Object.fromEntries(names.map((name) => [`/app/src/ui/${name}.tsx`, `export const ${name} = () => null;`])),
    });
    const tracer = createComponentTracer();
    const code = 'import { Part1, Part40 } from "@/ui"; export const App = () => <><Part1 /><Part40 /></>;';
    const expected = { Part1: "src/ui/Part1#Part1", Part40: "src/ui/Part40#Part40" };

    expect(await idsIn(code, modules, tracer)).toEqual(expected);
    expect(new Set(modules.reads).size).toBe(modules.reads.length);

    modules.reads.length = 0;
    modules.resolved.length = 0;
    expect(await idsIn(code, modules, tracer)).toEqual(expected);
    expect(modules.reads).toEqual([]);
    expect(modules.resolved).toEqual(["@/ui"]);

    modules.files["/app/src/ui/Part40.tsx"] = "export const Other = () => null;";
    modules.files["/app/src/ui/Part3.tsx"] = "export const Part40 = () => null;";
    expect(await idsIn(code, modules, tracer)).toEqual({ ...expected, Part40: "src/ui/Part3#Part40" });
    expect(modules.reads).toEqual(["/app/src/ui/Part3.tsx"]);
  });

  it("finds a component that moved to another file, or was added later", async () => {
    const modules = project({
      "/app/src/ui/index.ts": 'export * from "./Button";',
      "/app/src/ui/Button.tsx": BUTTON,
    });
    const tracer = createComponentTracer();
    const code = 'import { Button, Card } from "@/ui"; export const App = () => <Button><Card /></Button>;';
    expect(await idsIn(code, modules, tracer)).toEqual({ Button: "src/ui/Button#Button" });

    delete modules.files["/app/src/ui/Button.tsx"];
    modules.files["/app/src/ui/Button/index.ts"] = `${BUTTON} export const Card = () => null;`;
    modules.files["/app/src/ui/index.ts"] += "\n";
    expect(await idsIn(code, modules, tracer)).toEqual({
      Button: "src/ui/Button/index#Button",
      Card: "src/ui/Button/index#Card",
    });
  });
});
