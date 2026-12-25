import { describe, it, expect } from "vitest";
import { parse } from "@babel/parser";
import { decodeCallsites, type ModuleCallsites } from "./callsiteRecords.ts";
import { injectIdentity, markModule } from "./reactIdentity.ts";

const LAST_LINE = /\n;globalThis\.document&&\(globalThis\.__nudgeUiCallsites\?\?=\[\]\)\.push\((.*)\);\n$/;

/** What the page is told about the components a module uses. */
function registeredCallsites(code: string, componentIds?: Record<string, string>) {
  const result = markModule(code, "/project/src/App.tsx", "/project", { instrumentComponents: true })?.finish(componentIds);
  const said = LAST_LINE.exec(result?.code ?? "")?.[1];
  return said ? decodeCallsites(JSON.parse(said) as ModuleCallsites) : [];
}

describe("injectIdentity — data-src", () => {
  it("annotates the host definition even when a custom invocation cannot forward props", () => {
    const definition = `export function Button({ label }: { label: string }) { return <button>{label}</button>; }`;
    const result = injectIdentity(definition, "/src/Button.tsx");
    expect(result!.code).toContain('data-cid="Button"');
    expect(result!.code).toContain('data-src="src/Button.tsx:1:');
  });

  it("attributes nested host elements to their enclosing component through a fragment", () => {
    const code = `function Card() { return <><div><span>x</span></div></>; }`;
    const result = injectIdentity(code, "/src/Card.tsx");
    expect(result!.code.match(/data-cid="Card"/g)).toHaveLength(2);
  });

  it("gives repeated render sites distinct definition locations", () => {
    const code = `function List() { return <>{[1].map(x => <span key={x}>{x}</span>)}<span>end</span></>; }`;
    const result = injectIdentity(code, "/src/List.tsx")!.code;
    const sources = [...result.matchAll(/data-src="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(sources).size).toBe(2);
  });

  it("preserves all host-authored identity attributes", () => {
    const code = `function App() { return <div data-cid="Owned" data-src="owned:1:1" data-cprops="owned:true" />; }`;
    expect(injectIdentity(code, "/src/App.tsx")).toBeNull();
  });

  it("injects data-src as relPath:line:col with 1-indexed column", () => {
    const code = `const Button = () => (\n  <button>Save</button>\n);`;
    const res = injectIdentity(code, "/src/Button.tsx");
    expect(res).not.toBeNull();
    expect(res!.code).toContain('data-src="src/Button.tsx:2:4"');
  });

  it("strips a resolved project root prefix", () => {
    const code = `const Button = () => <button>Save</button>;`;
    const res = injectIdentity(code, "/projects/app/src/Button.tsx", "/projects/app");
    expect(res).not.toBeNull();
    expect(res!.code).toContain('data-src="src/Button.tsx:');
  });

  it("emits data-src with leading slash stripped when no root is provided", () => {
    const code = `const Button = () => <button>Save</button>;`;
    const res = injectIdentity(code, "/src/Button.tsx");
    expect(res).not.toBeNull();
    expect(res!.code).toMatch(/data-src="src\/Button\.tsx:\d+:\d+"/);
    expect(res!.code).not.toMatch(/data-src="\/src/);
  });

  it("emits data-src on a JSXMemberExpression component", () => {
    const code = `function App() { return <Foo.Bar />; }`;
    const res = injectIdentity(code, "/src/App.tsx");
    expect(res).not.toBeNull();
    expect(res!.code).toMatch(/data-src="src\/App\.tsx:\d+:\d+"/);
  });

  it("places identity attributes after TypeScript JSX type arguments", () => {
    const code = `function App() { return <ButtonLink<RouterProps> variant="primary" />; }`;
    const res = injectIdentity(code, "/src/App.tsx");
    expect(res).not.toBeNull();
    expect(res!.code).toContain(
      '<ButtonLink<RouterProps> data-cid="ButtonLink"',
    );
    expect(res!.code).not.toContain("<ButtonLink data-cid");
  });


});

describe("injectIdentity — the root element", () => {
  const layout = (html: string): string => injectIdentity(`const Layout = () => ${html};`, "/src/Layout.tsx")!.code;

  it("keeps React from warning about what Nudge sets on it", () => {
    expect(layout(`<html lang="en"><body /></html>`)).toContain(` suppressHydrationWarning lang="en">`);
  });

  it("leaves the app's own choice alone", () => {
    expect(layout(`<html suppressHydrationWarning={false}><body /></html>`)).not.toContain(` suppressHydrationWarning `);
  });
});

describe("injectIdentity — data-cprops", () => {
  it("serialises a string literal prop", () => {
    const code = `function App() { return <Button variant="primary">Save</Button>; }`;
    const res = injectIdentity(code, "/src/App.tsx");
    expect(res).not.toBeNull();
    expect(res!.code).toContain('data-cprops="variant:primary"');
  });

  it("serialises a numeric literal prop", () => {
    const code = `function App() { return <Counter count={5}>x</Counter>; }`;
    const res = injectIdentity(code, "/src/App.tsx");
    expect(res).not.toBeNull();
    expect(res!.code).toContain("count:5");
  });

  it("serialises a boolean shorthand prop as key:true", () => {
    const code = `function App() { return <Button primary>x</Button>; }`;
    const res = injectIdentity(code, "/src/App.tsx");
    expect(res).not.toBeNull();
    expect(res!.code).toContain("primary:true");
  });

  it("serialises a boolean literal prop {false}", () => {
    const code = `function App() { return <Button disabled={false}>x</Button>; }`;
    const res = injectIdentity(code, "/src/App.tsx");
    expect(res).not.toBeNull();
    expect(res!.code).toContain("disabled:false");
  });

  it("serialises an inline arrow function prop as fn(name)", () => {
    const code = `function App() { return <Button onClick={() => {}}>x</Button>; }`;
    const res = injectIdentity(code, "/src/App.tsx");
    expect(res).not.toBeNull();
    expect(res!.code).toContain("onClick:fn(onClick)");
  });

  it("omits bare identifier props (PLAN.md canonical example omits onClick={handleClick})", () => {
    const code = `function App() { return <Button onClick={handleClick}>x</Button>; }`;
    const res = injectIdentity(code, "/src/App.tsx");
    expect(res).not.toBeNull();
    expect(res!.code).not.toContain("onClick:");
    expect(res!.code).not.toMatch(/data-cprops="onClick/);
  });

  it("treats a non-function identifier (string const) as omitted too", () => {
    const code = `function App() { const title = "x"; return <Button title={title} variant="primary">Save</Button>; }`;
    const res = injectIdentity(code, "/src/App.tsx");
    expect(res).not.toBeNull();
    expect(res!.code).not.toContain("title:fn(title)");
    expect(res!.code).not.toMatch(/title:/);
    expect(res!.code).toContain("variant:primary");
  });

  it("omits object/array/member-expression expression props", () => {
    const code = `function App() { return <Card style={{ color: "red" }} items={[1,2]} onClick={obj.handleClick}>x</Card>; }`;
    const res = injectIdentity(code, "/src/App.tsx");
    expect(res).not.toBeNull();
    expect(res!.code).not.toContain("style:");
    expect(res!.code).not.toContain("items:");
    expect(res!.code).not.toContain("onClick:fn");
  });

  it("does not emit data-cprops when there are no serialisable props", () => {
    const code = `function App() { return <Card style={{ color: "red" }} {...rest}>x</Card>; }`;
    const res = injectIdentity(code, "/src/App.tsx");
    expect(res).not.toBeNull();
    expect(res!.code).not.toContain("data-cprops=");
  });

  it("joins multiple serialisable props with a comma, no spaces", () => {
    const code = `function App() { return <Button variant="primary" size="large">Save</Button>; }`;
    const res = injectIdentity(code, "/src/App.tsx");
    expect(res).not.toBeNull();
    expect(res!.code).toContain('data-cprops="variant:primary,size:large"');
  });

  it("escapes quotes in serialised string props", () => {
    const code = `function App() { return <Field placeholder={'{"orientation":"Vertical"}'} />; }`;
    const res = injectIdentity(code, "/src/App.tsx");
    expect(res).not.toBeNull();
    expect(res!.code).toContain(
      "data-cprops=\"placeholder:{&quot;orientation&quot;:&quot;Vertical&quot;}\"",
    );
    expect(() =>
      parse(res!.code, {
        sourceType: "module",
        plugins: ["jsx", "typescript"],
      }),
    ).not.toThrow();
  });

  it("emits all three attrs together on a realistic Button", () => {
    const code = `function App() { return <Button variant="primary" onClick={() => {}}>Save</Button>; }`;
    const res = injectIdentity(code, "/src/App.tsx");
    expect(res).not.toBeNull();
    expect(res!.code).toContain('data-cid="Button"');
    expect(res!.code).toMatch(/data-src="src\/App\.tsx:\d+:\d+"/);
    expect(res!.code).toContain('data-cprops="variant:primary,onClick:fn(onClick)"');
  });

  it("does not duplicate any of the three attrs on re-run", () => {
    const code = `function App() { return <Button variant="primary">Save</Button>; }`;
    const once = injectIdentity(code, "/src/App.tsx");
    expect(once).not.toBeNull();
    const twice = injectIdentity(once!.code, "/src/App.tsx");
    expect(twice).toBeNull();
  });

  it("skips identity attrs when serialising cprops", () => {
    const code = `function App() { return <Button data-cid="X" variant="primary">Save</Button>; }`;
    const res = injectIdentity(code, "/src/App.tsx");
    expect(res).not.toBeNull();
    const cidMatches = res!.code.match(/data-cid="X"/g);
    expect(cidMatches?.length).toBe(1);
    expect(res!.code).toContain('data-cprops="variant:primary"');
    expect(res!.code).not.toMatch(/data-cprops="[^"]*data-cid/);
  });
});

describe("injectIdentity — component callsites", () => {
  it("tells the page about each use of a component, and leaves the element as it was written", () => {
    const code = `function App() { return <Button variant="primary" disabled={false}>Save</Button>; } function Button() { return null; }`;
    const result = injectIdentity(code, "/project/src/App.tsx", "/project", { instrumentComponents: true });

    expect(LAST_LINE.exec(result!.code)?.[1])
      .toBe('["src/App.tsx",{"Button":"src/App#Button"},[[1,26,"Button","variant disabled children"]]]');
    expect(result?.code).toContain(
      'return <Button data-cid="Button" data-src="src/App.tsx:1:26" data-cprops="variant:primary,disabled:false" variant="primary" disabled={false}>Save</Button>;',
    );
    expect(registeredCallsites(code)).toEqual([{
      callsiteId: "src/App.tsx:1:26",
      componentId: "src/App#Button",
      componentName: "Button",
      file: "src/App.tsx",
      line: 1,
      column: 26,
      authoredProps: { variant: "literal", disabled: "literal", children: "literal" },
    }]);
  });

  it("records how each prop is written", () => {
    const props = (jsx: string) => registeredCallsites(`const App = ({ label, rest, items }) => ${jsx};`)[0]?.authoredProps;

    expect(props(`<Button aria-label="Go" size={2} wide onClick={run} />`)).toEqual({
      "aria-label": "literal", size: "literal", wide: "literal", onClick: "expression",
    });
    expect(props("<Button {...rest} label={label} />")).toEqual({ "...": "spread", label: "expression" });
    expect(props("<Button>Save</Button>")).toEqual({ children: "literal" });
    expect(props("<Button>{label}</Button>")).toEqual({ children: "expression" });
    expect(props("<Button>{...items}</Button>")).toEqual({ children: "spread" });
    expect(props("<Button><b>Save</b></Button>")).toEqual({});
    expect(props(`<Button key="a" ref={rest} />`)).toEqual({});
  });

  it("names the export a component comes from, as far as the import tells", () => {
    const ids = registeredCallsites(`
      import Card from "./ui/Card";
      import { Button as Action, Tabs } from "@acme/ui";
      import * as Menu from "../menu";
      const Local = styled.div\`color: red\`;
      export const App = () => <><Card /><Action /><Tabs.List /><Menu.Item /><Local /></>;
    `).map(({ componentName, componentId }) => [componentName, componentId]);

    expect(ids).toEqual([
      ["Card", "src/ui/Card#default"],
      ["Action", "@acme/ui#Button"],
      ["Tabs.List", "@acme/ui#Tabs.List"],
      ["Menu.Item", "menu#Item"],
      ["Local", "src/App#Local"],
    ]);
  });

  it("lists the imported components, and takes the ids they were traced to", () => {
    const code = `
      import { Button } from "@/ui";
      const Local = () => <hr />;
      export const App = () => <main><Button /><Button /><Local /></main>;
    `;
    const marked = markModule(code, "/project/src/App.tsx", "/project", { instrumentComponents: true });

    expect([...marked!.imported]).toEqual([["Button", { source: "@/ui", exportName: "Button" }]]);
    expect(registeredCallsites(code, { Button: "src/ui/Button#Button" }).map(({ componentId }) => componentId))
      .toEqual(["src/ui/Button#Button", "src/ui/Button#Button", "src/App#Local"]);
  });

  it("keeps the children and slots a component receives exactly as written", () => {
    const code = `
      import { Tabs, Tab } from "./tabs";
      export const App = () => <Tabs aside={<Tab />}>{open && <><Tab label="a" /><span>b</span></>}</Tabs>;
    `;
    const result = injectIdentity(code, "/src/App.tsx", undefined, { instrumentComponents: true })!;
    const unmarked = result.code.replace(LAST_LINE, "").replace(/ data-[\w-]+="[^"]*"/g, "");

    expect(unmarked).toBe(code);
  });

  it("leaves elements, React's own fragments and components with an authored mark out", () => {
    const code = `
      import React, { Fragment } from "react";
      export const App = () => <main><Fragment key="a"><span /></Fragment><React.Fragment /><Card data-src="custom" /></main>;
    `;
    const result = injectIdentity(code, "/src/App.tsx", undefined, { instrumentComponents: true });

    expect(result?.code).not.toMatch(LAST_LINE);
    expect(result?.code).not.toMatch(/<(?:React\.)?Fragment[^>]*data-/);
    expect(result?.code).toContain("<span data-cid=");
  });

  it("only marks the elements when the page has no use for components", () => {
    const result = injectIdentity(`const App = () => <Button />;`, "/src/App.tsx");
    expect(result?.code).toBe(`const App = () => <Button data-cid="Button" data-src="src/App.tsx:1:20" />;`);
  });

  it("keeps the module valid whatever stands around a component", () => {
    const code = `function App() { return <><Meta/><Links/>{list.map((item) => <Item key={item} />)}</>; }`;
    const result = injectIdentity(code, "/src/App.tsx", undefined, { instrumentComponents: true });

    expect(() => parse(result!.code, { sourceType: "module", plugins: ["jsx", "typescript"] })).not.toThrow();
  });

  it("adds nothing in front of a module's own first line, and stands clear of an open last one", () => {
    const code = `"use client";\nconst App = () => <Button />; // the end`;
    const result = injectIdentity(code, "/src/App.tsx", undefined, { instrumentComponents: true })!;

    expect(result.code.startsWith(`"use client";\nconst App = () => <Button `)).toBe(true);
    expect(result.code).toMatch(/\/\/ the end\n;globalThis\.document&&/);
  });

  it("does not register anything twice when a module passes through again", () => {
    const code = `const App = () => <Button />;`;
    const once = injectIdentity(code, "/src/App.tsx", undefined, { instrumentComponents: true })!;
    expect(injectIdentity(once.code, "/src/App.tsx", undefined, { instrumentComponents: true })).toBeNull();
  });

  it("keeps out-of-root identity project-relative instead of machine-absolute", () => {
    const result = injectIdentity(
      "export function Button() { return <button />; }",
      "/repo/packages/ui/src/Button.tsx",
      "/repo/apps/web",
    );

    expect(result?.code).toContain('data-src="../../packages/ui/src/Button.tsx:1:');
    expect(result?.code).not.toContain("/repo/packages/ui/src/Button.tsx");
  });
});
