// @vitest-environment jsdom
import ts from "typescript";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as React from "react";
import type { Root } from "react-dom/client";
import { injectIdentity } from "../../../compiler/reactIdentity.ts";
import { applyRendererProjection } from "../../canvas/rendererStylesheet.ts";
import { makeComponentChange } from "../../changes/_testUtils.ts";
import type { ChangeRecord, ElementChangeRecord } from "../../changes/types.ts";
import { compileDraftProjection } from "../../projection/draftProjection.ts";
import type { ComponentPropValue } from "../types.ts";
import { REACT_RENDERER_CAPTURE_SCRIPT } from "./rendererCaptureScript.ts";
import * as runtime from "./runtime.ts";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let createRoot: typeof import("react-dom/client").createRoot;

beforeAll(async () => {
  new Function(REACT_RENDERER_CAPTURE_SCRIPT)();
  ({ createRoot } = await import("react-dom/client"));
});

type Exports = Record<string, React.ComponentType>;

/** Runs a module the way a page gets it: marked, and compiled. */
function load(source: string, packages: Record<string, object> = {}): Exports {
  const code = `import * as React from "react";\n${source}`;
  const marked = injectIdentity(code, "/app/src/App.tsx", "/app", { instrumentComponents: true })?.code ?? code;
  const { outputText } = ts.transpileModule(marked, {
    compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const modules: Record<string, object> = { react: React, ...packages };
  const exports: Exports = {};
  new Function("require", "exports", outputText)((id: string) => modules[id], exports);
  return exports;
}

describe("a compiled module on the page", () => {
  let root: Root;
  let host: HTMLElement;
  let stop: () => void;

  beforeEach(() => {
    stop = runtime.startReactComponentRuntime();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    React.act(() => stop());
    React.act(() => root.unmount());
    host.remove();
    document.getElementById("nudge-ui-styles")?.remove();
  });

  const render = (component: React.ComponentType | undefined, strict = false): void => {
    const element = React.createElement(component!);
    React.act(() => root.render(strict ? React.createElement(React.StrictMode, null, element) : element));
  };
  const element = (selector: string): HTMLElement => host.querySelector<HTMLElement>(selector)!;
  const usedAt = (selector: string) => runtime.inspectReactComponentTargets(element(selector))
    .map(({ meta, mountedCount }) => [meta.componentName, meta.line, mountedCount]);
  const rootsOf = (selector: string) => runtime.inspectReactRootInvocations(element(selector))
    ?.map(({ callsiteId, componentName }) => `${componentName} ${callsiteId.split(":")[1]}`);
  const override = async (selector: string, name: string, prop: string, value: ComponentPropValue): Promise<void> => {
    const target = runtime.inspectReactComponentTargets(element(selector)).find(({ meta }) => meta.componentName === name);
    await React.act(async () => runtime.replaceReactComponentOverrides([
      { framework: "react", callsiteId: target!.meta.callsiteId, prop, value },
    ]));
  };

  it("leaves components that look at their children alone", () => {
    const { App } = load(`
      const Tab = ({ label }) => <button>{label}</button>;
      const Tabs = ({ children }) => <nav>{React.Children.toArray(children).filter((child) => child.type === Tab)}</nav>;
      const Column = () => null;
      const Table = ({ children }) => <p>{React.Children.map(children, (column) => column.props.render("cell"))}</p>;
      const Steps = ({ children }) => <ol>{React.Children.map(children, (step, index) => React.cloneElement(step, { index }))}</ol>;
      const Step = ({ index }) => <li>{index}</li>;
      export const App = () => (
        <main>
          <Tabs><Tab label="One" /><Tab label="Two" /></Tabs>
          <Table><Column render={(value) => <b>{value}</b>} /></Table>
          <Steps><Step /><Step /></Steps>
        </main>
      );
    `);
    render(App);
    const plain = host.innerHTML.replace(/ data-[\w-]+="[^"]*"/g, "");

    expect(plain).toBe("<main><nav><button>One</button><button>Two</button></nav><p><b>cell</b></p><ol><li>0</li><li>1</li></ol></main>");
    expect(usedAt("button")).toEqual([["Tab", 11, 1], ["Tabs", 11, 1]]);
  });

  it("tells a component's own tag from the one whose props it spreads", async () => {
    const { App } = load(`
      const Base = ({ tone, ...rest }) => <button {...rest} className={tone} />;
      const Button = (props) => <Base tone="calm" {...props} />;
      export const App = () => <Button title="Save" />;
    `);
    render(App);
    expect(usedAt("button")).toEqual([["Base", 4, 1], ["Button", 5, 1]]);
    expect(rootsOf("button")).toEqual(["Base 4", "Button 5"]);

    const [base] = runtime.inspectReactComponentTargets(element("button"));
    expect(base?.props).toEqual({ tone: "calm", title: "Save" });

    await override("button", "Button", "tone", "loud");
    expect(element("button").className).toBe("loud");
    await override("button", "Base", "tone", "bright");
    expect(element("button").className).toBe("bright");
  });

  it("tells a child from the component that merges its props into it", () => {
    const { App } = load(`
      const Slot = ({ children, ...rest }) => React.cloneElement(children, { ...rest, ...children.props });
      const Button = ({ asChild, ...rest }) => { const Tag = asChild ? Slot : "button"; return <Tag {...rest} />; };
      const Link = ({ to, children }) => <a href={to}>{children}</a>;
      export const App = () => <Button asChild><Link to="/home">Home</Link></Button>;
    `);
    render(App);
    expect(usedAt("a")).toEqual([["Link", 6, 1], ["Tag", 4, 1], ["Button", 6, 1]]);
  });

  it("counts a package's component once when it passes its props to another one inside an element", async () => {
    const Input = (props: { size?: string }) => React.createElement("input", { className: props.size });
    const Field = (props: object) => React.createElement("label", null, React.createElement(Input, props));
    const { App } = load(`
      import { Field } from "@acme/ui";
      export const App = () => <Field size="s" />;
    `, { "@acme/ui": { Field } });
    render(App);

    expect(usedAt("input")).toEqual([["Field", 4, 1]]);
    expect(rootsOf("label")).toEqual(["Field 4"]);
    expect(rootsOf("input")).toEqual([]);
    await override("input", "Field", "size", "l");
    expect(element("input").className).toBe("l");
  });

  it("counts every level of a component that renders itself", () => {
    const { App } = load(`
      const Tree = ({ depth, ...rest }) => (
        <ul>{depth > 0 && <Tree {...rest} depth={depth - 1} />}</ul>
      );
      const List = ({ depth }) => <ol>{depth > 0 && <List depth={depth - 1} />}</ol>;
      export const App = () => <><Tree depth={2} /><List depth={2} /></>;
    `);
    render(App);
    expect(usedAt("ul ul ul")).toEqual([["Tree", 4, 2], ["Tree", 7, 1]]);
    expect(usedAt("ol ol ol")).toEqual([["List", 6, 2], ["List", 7, 1]]);
  });

  it("counts what is mounted, also in strict mode", () => {
    const { Two, One } = load(`
      const Label = ({ text }) => <span>{text}</span>;
      const Item = ({ text }) => <Label text={text} />;
      export const Two = () => <div><Item text="a" /><Item text="b" /></div>;
      export const One = () => <Item text="a" />;
    `);
    render(Two, true);
    expect(usedAt("span")).toEqual([["Label", 4, 2], ["Item", 5, 1]]);
    render(One, true);
    expect(usedAt("span")).toEqual([["Label", 4, 1], ["Item", 6, 1]]);
  });

  it("lists the components that draw an element and nothing else, nearest first", () => {
    const { App } = load(`
      const Toolbar = () => <div id="toolbar"><i id="tool" /></div>;
      const Stage = () => <Toolbar />;
      const Pair = () => <><b id="first" /><b id="second" /></>;
      export const App = () => <><Stage /><Pair /></>;
    `);
    render(App);
    expect(rootsOf("#toolbar")).toEqual(["Toolbar 4", "Stage 6"]);
    expect(rootsOf("#tool")).toEqual([]);
    expect(rootsOf("#first")).toEqual([]);
    expect(runtime.inspectReactRootInvocations(document.createElement("div"))).toBeNull();
  });

  it("knows the components of code that ran, and what it drew, before the inspector started", async () => {
    stop();
    const { App } = load(`
      const Badge = ({ tone }) => <em>{tone}</em>;
      export const App = () => <Badge tone="calm" />;
    `);
    render(App);
    stop = runtime.startReactComponentRuntime();

    expect(usedAt("em")).toEqual([["Badge", 4, 1]]);
    await override("em", "Badge", "tone", "loud");
    expect(host.textContent).toBe("loud");
    React.act(() => stop());
    expect(host.textContent).toBe("calm");
  });

  it("applies an edit to a component whose code loads later", async () => {
    await React.act(async () => runtime.replaceReactComponentOverrides([
      { framework: "react", callsiteId: "src/App.tsx:5:2", prop: "tone", value: "loud" },
    ]));
    const { App } = load(`
      const Badge = ({ tone }) => <em>{tone}</em>;
      export const App = () => (
<Badge tone="calm" />);
    `);
    render(App);
    await React.act(async () => undefined);
    expect(usedAt("em")).toEqual([["Badge", 5, 1]]);
    expect(host.textContent).toBe("loud");
  });

  describe("directly inside a boundary", () => {
    const Button = ({ tone, size }: { tone?: string; size?: string }) => React.createElement("button", null, `${tone} ${size}`);
    const LazyButton = React.lazy(async () => ({ default: Button }));
    const packages = { "@acme/ui": { Button, LazyButton } };
    const imports = `import { Button, LazyButton } from "@acme/ui";`;

    it.each([
      ["alone", `<React.Suspense><Button tone="calm" size="s" /></React.Suspense>`],
      ["lazy", `<React.Suspense><LazyButton tone="calm" size="s" /></React.Suspense>`],
      ["in a list", `<React.Suspense>{null}<i /><Button tone="calm" size="s" /></React.Suspense>`],
      ["in a fragment", `<React.Suspense><><i /><Button tone="calm" size="s" /></></React.Suspense>`],
      ["in Activity", `<React.Activity><Button tone="calm" size="s" /></React.Activity>`],
    ])("edits a component %s, and gives its own value back", async (_, jsx) => {
      const { App } = load(`${imports}\nexport const App = () => ${jsx};`, packages);
      render(App);
      await React.act(async () => undefined);
      const { callsiteId } = runtime.inspectReactComponentTargets(element("button"))[0]!.meta;
      const change = (prop: string, value: string) => ({ framework: "react" as const, callsiteId, prop, value });

      await React.act(async () => runtime.replaceReactComponentOverrides([change("tone", "loud"), change("size", "l")]));
      expect(host.textContent).toBe("loud l");
      render(App);
      await React.act(async () => undefined);
      expect(host.textContent).toBe("loud l");
      await React.act(async () => runtime.replaceReactComponentOverrides([change("size", "l")]));
      expect(host.textContent).toBe("calm l");
      await React.act(async () => runtime.replaceReactComponentOverrides([]));
      expect(host.textContent).toBe("calm s");
    });

    it("edits two next to each other", async () => {
      const { App } = load(`${imports}
        export const App = () => <React.Suspense><Button tone="a" size="s" />
          <Button tone="b" size="s" /></React.Suspense>;`, packages);
      render(App);
      const changes = [...host.querySelectorAll("button")].map((button) => ({
        framework: "react" as const,
        callsiteId: runtime.inspectReactComponentTargets(button)[0]!.meta.callsiteId,
        prop: "size",
        value: "l",
      }));
      await React.act(async () => runtime.replaceReactComponentOverrides(changes));
      expect(host.textContent).toBe("a lb l");
    });

    it("stops trying when an override does not hold", async () => {
      let renders = 0;
      const Counted = ({ tone }: { tone?: string }) => {
        renders += 1;
        if (renders > 100) throw new Error("It never ends");
        return React.createElement("button", null, tone);
      };
      // A child that is not an element yet, as a server sends them, cannot be edited on the boundary.
      const Later = ({ children }: { children: React.ReactNode }) => {
        const [later] = React.useState(() => Promise.resolve(children));
        return React.createElement(React.Suspense, null, later);
      };
      const { App } = load(`
        import { Counted, Later } from "@acme/ui";
        export const App = () => <Later><Counted tone="calm" /></Later>;
      `, { "@acme/ui": { Counted, Later } });
      await React.act(async () => root.render(React.createElement(App!)));
      expect(host.textContent).toBe("calm");
      await override("button", "Counted", "tone", "loud");
      expect(renders).toBeLessThan(20);
      expect(host.textContent).toBe("calm");
    });
  });

  it("renders a component again for a change to its props, and not for a style", async () => {
    let renders = 0;
    const Button = ({ variant }: { variant?: string }): React.ReactElement => {
      renders += 1;
      return React.createElement("button", { "data-variant": variant });
    };
    const { App } = load(`
      import { Button } from "@acme/ui";
      export const App = () => <Button variant="primary" />;
    `, { "@acme/ui": { Button } });
    render(App);
    const { callsiteId } = runtime.inspectReactComponentTargets(element("button"))[0]!.meta;
    const variant = makeComponentChange({ target: { callsiteId }, after: "secondary" });
    const color: ElementChangeRecord = {
      cid: "Button",
      file: "src/App.tsx",
      line: 4,
      selector: '[data-cid="Button"]',
      property: "color",
      oldToken: null,
      newToken: null,
      rawValue: "red",
      source: { file: "src/App.tsx", line: 4, component: "Button" },
    };
    const project = async (changes: readonly ChangeRecord[]): Promise<number> => {
      const before = renders;
      await React.act(async () => applyRendererProjection(compileDraftProjection({ revision: 1, changes, structuralChanges: [] })));
      return renders - before;
    };

    expect(await project([variant])).toBe(1);
    expect(element("button").dataset.variant).toBe("secondary");
    expect(await project([variant, color])).toBe(0);
    expect(document.getElementById("nudge-ui-styles")?.textContent).toContain("color: red;");
    expect(await project([color])).toBe(1);
    expect(element("button").dataset.variant).toBe("primary");
  });
});
