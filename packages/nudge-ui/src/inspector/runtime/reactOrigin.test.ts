// @vitest-environment jsdom
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import type { ReactFiber } from "./reactFiberTree.ts";
import { kinship, readComponentTrail } from "./componentTrail.ts";
import { createOriginReader, type OriginReader } from "./reactOrigin.ts";

const ORIGIN = location.origin;
const CARD = `export function OrderCard({ order }) {
  return (
    <article className="card">
      <h2>{order.title}</h2>
      <Button>Open</Button>
    </article>
  );
}
`;

interface Compiled { readonly code: string; readonly map: string }

/** What a dev server serves: the module with React's transform applied, and its real source map. */
function compile(source: string, fileName: string): Compiled {
  const { outputText, sourceMapText } = ts.transpileModule(source, {
    fileName,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSXDev, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, sourceMap: true, inlineSources: true },
  });
  return { code: outputText.replace(/\/\/# sourceMappingURL=.*$/m, ""), map: sourceMapText ?? "" };
}

function withInlineMap({ code, map }: Compiled): string {
  return `${code}\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(map).toString("base64")}\n`;
}

/** Line and column, from 1, of the call that creates `tag`. */
function callSite(code: string, tag: string): string {
  const at = code.search(new RegExp(`_jsxDEV\\("?${tag}\\b`));
  if (at < 0) throw new Error(`${tag} is not in the compiled code`);
  const before = code.slice(0, at).split("\n");
  return `${before.length}:${before.at(-1)!.length + 1}`;
}

function trace(...frames: string[]): Error {
  const error = new Error("react-stack-top-frame");
  error.stack = [
    "Error: react-stack-top-frame",
    `    at exports.jsxDEV (${ORIGIN}/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1:196:25)`,
    ...frames.map((frame) => `    at ${frame}`),
    `    at Object.react_stack_bottom_frame (${ORIGIN}/node_modules/.vite/deps/react-dom_client.js?v=1:14132:12)`,
    `    at renderWithHooks (${ORIGIN}/src/never-read.tsx:1:1)`,
  ].join("\n");
  return error;
}

const HOST = 5;
const FUNCTION = 0;

function fiber(type: unknown, parent: ReactFiber | null, rest: Partial<ReactFiber> = {}): ReactFiber {
  const made: ReactFiber = { tag: typeof type === "string" ? HOST : FUNCTION, type, key: null, index: 0, return: parent, memoizedProps: {}, ...rest };
  if (parent) {
    made.sibling = parent.child ?? null;
    parent.child = made;
  }
  return made;
}

function elementOf(made: ReactFiber): Element {
  const element = document.createElement(String(made.type));
  Object.defineProperty(element, "__reactFiber$test", { value: made, writable: true, configurable: true, enumerable: true });
  return element;
}

function server(files: Record<string, string>) {
  return vi.fn(async (url: string) => {
    const text = files[url.replace(ORIGIN, "")];
    if (text === undefined) throw new Error(`404 ${url}`);
    return text;
  });
}

function App() { return null; }
function OrderCard() { return null; }
function Button() { return "button"; }

const compiled = compile(CARD, "OrderCard.tsx");
const cardFrame = (tag: string, name = "OrderCard") => `${name} (${ORIGIN}/src/OrderCard.tsx:${callSite(compiled.code, tag)})`;

function cardTree() {
  const app = fiber(App, null, { _debugOwner: null, _debugStack: trace() });
  const card = fiber(OrderCard, app, { _debugOwner: app, _debugStack: trace(`App (${ORIGIN}/src/App.tsx:1:1)`) });
  const article = fiber("article", card, { _debugOwner: card, _debugStack: trace(cardFrame("article")), memoizedProps: { className: "card" } });
  const title = fiber("h2", article, { _debugOwner: card, _debugStack: trace(cardFrame("h2")) });
  return { app, card, article, title };
}

async function settle(reader: OriginReader, element: Element) {
  const origin = await reader.resolve(element);
  expect(reader.peek(element)).toEqual(origin);
  return origin;
}

describe("createOriginReader with React 19 traces", () => {
  it("gives the tag's own line and column through the served module's map", async () => {
    const reader = createOriginReader({ fetchText: server({ "/src/OrderCard.tsx": withInlineMap(compiled) }) });
    const { article, title } = cardTree();
    expect(await settle(reader, elementOf(article))).toMatchObject({ position: { file: "src/OrderCard.tsx", line: 3, column: 6 }, component: "OrderCard", inside: null });
    expect(await settle(reader, elementOf(title))).toMatchObject({ position: { file: "src/OrderCard.tsx", line: 4, column: 8 }, component: "OrderCard", inside: null });
  });

  it("hands over the text that a position is about", async () => {
    const reader = createOriginReader({ fetchText: server({ "/src/OrderCard.tsx": withInlineMap(compiled) }) });
    const { article, title } = cardTree();
    const origin = await settle(reader, elementOf(article));
    expect(origin?.lines).toEqual(CARD.split("\n"));
    expect((await settle(reader, elementOf(title)))?.lines).toBe(origin?.lines);
  });

  it("says undefined while the first answer is loading", async () => {
    const reader = createOriginReader({ fetchText: server({ "/src/OrderCard.tsx": withInlineMap(compiled) }) });
    const element = elementOf(cardTree().article);
    expect(reader.peek(element)).toBeUndefined();
    await reader.resolve(element);
    expect(reader.peek(element)?.position.line).toBe(3);
  });

  it("points at where a package component is used, and at the way down inside it", async () => {
    const reader = createOriginReader({ fetchText: server({ "/src/OrderCard.tsx": withInlineMap(compiled) }) });
    const { card, article } = cardTree();
    const inPackage = `Button (${ORIGIN}/node_modules/.vite/deps/@acme_kit.js?v=12345678:5:28)`;
    const button = fiber(Button, article, { index: 1, _debugOwner: card, _debugStack: trace(cardFrame("Button")) });
    const outer = fiber("button", button, { _debugOwner: button, _debugStack: trace(inPackage) });
    const label = fiber("span", outer, { index: 2, _debugOwner: button, _debugStack: trace(inPackage) });
    expect(await settle(reader, elementOf(label))).toMatchObject({
      position: { file: "src/OrderCard.tsx", line: 5, column: 8 },
      component: "OrderCard",
      inside: { component: "Button", path: "button:0>span:2" },
    });
  });

  it("names the component around a render prop, not the package component that called it", async () => {
    const reader = createOriginReader({ fetchText: server({ "/src/OrderCard.tsx": withInlineMap(compiled) }) });
    const { card, article } = cardTree();
    const list = fiber(function List() {}, article, { _debugOwner: card, _debugStack: trace(cardFrame("Button")) });
    const row = fiber("h2", list, {
      _debugOwner: list,
      _debugStack: trace(cardFrame("h2", "renderItem"), `List (${ORIGIN}/node_modules/.vite/deps/list.js?v=12345678:9:9)`),
    });
    expect(await settle(reader, elementOf(row))).toMatchObject({ position: { line: 4 }, component: "OrderCard", inside: null });
  });

  it("reads linked maps with sections", async () => {
    const chunk = `// chunk\n// header\n${compiled.code}\n//# sourceMappingURL=chunk.js.map`;
    const inner = { ...JSON.parse(compiled.map), sources: ["file:///work/shop/app/OrderCard.tsx"] };
    const fetchText = server({
      "/_next/static/chunks/chunk.js": chunk,
      "/_next/static/chunks/chunk.js.map": JSON.stringify({ version: 3, sources: [], sections: [{ offset: { line: 2, column: 0 }, map: inner }] }),
    });
    const { app, article } = cardTree();
    app._debugInfo = [{ name: "Layout", stack: [["Layout", "file:///work/shop/.next/dev/server/chunks/a.js", 1, 1, 0, 0]] }];
    const [line, column] = callSite(compiled.code, "article").split(":").map(Number);
    article._debugStack = trace(`OrderCard (${ORIGIN}/_next/static/chunks/chunk.js:${line! + 2}:${column})`);
    expect(await settle(createOriginReader({ fetchText }), elementOf(article))).toMatchObject({ position: { file: "app/OrderCard.tsx", line: 3, column: 6 } });
  });

  it("follows a server component's owner and file address", async () => {
    const chunk = "file:///work/shop/.next/dev/server/chunks/ssr/[root]__1.js";
    const map = JSON.stringify({ ...JSON.parse(compiled.map), sources: ["file:///work/shop/app/OrderCard.tsx"] });
    const fetchText = server({ [`/__nextjs_source-map?filename=${encodeURIComponent(chunk)}`]: map });
    const at = (tag: string) => trace(`OrderCard (about://React/Server/${encodeURI(chunk)}?7:${callSite(compiled.code, tag)})`);
    const page = { name: "OrderCard", env: "Server", owner: null, debugStack: trace() };
    const packaged = { name: "Button", env: "Server", owner: page, debugStack: at("Button") };
    const root = fiber({}, null, { tag: 3 });
    const article = fiber("article", root, { _debugOwner: page, _debugStack: at("article"), _debugInfo: [page] });
    // Next leaves package frames out of a server trace altogether.
    const button = fiber("button", article, { _debugOwner: packaged, _debugStack: trace(), _debugInfo: [packaged] });
    expect(await settle(createOriginReader({ fetchText }), elementOf(article))).toBeNull();
    expect(fetchText).not.toHaveBeenCalled();
    document.head.innerHTML = `<script src="/_next/static/chunks/main-app.js"></script>`;
    const reader = createOriginReader({ fetchText });
    expect(await settle(reader, elementOf(article))).toMatchObject({ position: { file: "app/OrderCard.tsx", line: 3, column: 6 }, component: "OrderCard", inside: null });
    expect(await settle(reader, elementOf(button))).toMatchObject({
      position: { file: "app/OrderCard.tsx", line: 5, column: 8 },
      component: "OrderCard",
      inside: { component: "Button", path: "button:0" },
    });
  });

  it("uses the element the parent holds when the fiber kept its first trace", async () => {
    const reader = createOriginReader({ fetchText: server({ "/src/OrderCard.tsx": withInlineMap(compiled) }) });
    const { article, title } = cardTree();
    title.memoizedProps = { children: "Now" };
    title._debugStack = trace(cardFrame("article"));
    article.memoizedProps = { children: [{ type: "h2", props: title.memoizedProps, _owner: title._debugOwner, _debugStack: trace(cardFrame("h2")) }] };
    expect(await settle(reader, elementOf(title))).toMatchObject({ position: { line: 4 } });
  });

  it("follows a component's first element through an edit of its file", async () => {
    const files = { "/src/OrderCard.tsx": withInlineMap(compiled) };
    const reader = createOriginReader({ fetchText: server(files) });
    const { card, article } = cardTree();
    const element = elementOf(article);
    await reader.resolve(element);
    files["/src/OrderCard.tsx"] = withInlineMap(compile(`// one\n// two\n${CARD}`, "OrderCard.tsx"));
    card.type = function OrderCard() { return "edited"; };
    article.memoizedProps = { className: "card" };
    article.alternate = { ...article, alternate: article };
    expect(await settle(reader, element)).toMatchObject({ position: { file: "src/OrderCard.tsx", line: 5, column: 6 } });
  });

  it("gives nothing rather than a branch that is no longer shown", async () => {
    const reader = createOriginReader({ fetchText: server({ "/src/OrderCard.tsx": withInlineMap(compiled) }) });
    const { article } = cardTree();
    article.memoizedProps = { className: "skeleton" };
    article.alternate = { ...article, alternate: article };
    expect(await settle(reader, elementOf(article))).toBeNull();
  });

  it("finds elements past React's trace limit through another instance of their component", async () => {
    const reader = createOriginReader({ fetchText: server({ "/src/OrderCard.tsx": withInlineMap(compiled) }) });
    const traced = cardTree().title;
    const { title } = cardTree();
    title._debugStack = trace(`UnknownOwner (${ORIGIN}/node_modules/.vite/deps/react.js?v=1:1:1)`);
    const lone = fiber("p", null, { _debugOwner: null, _debugStack: title._debugStack });
    const [found, , none] = await Promise.all([title, traced, lone].map((each) => reader.resolve(elementOf(each))));
    expect(found).toMatchObject({ position: { line: 4 }, inside: null });
    expect(none).toBeNull();
  });
});

describe("createOriginReader with React 18 marks", () => {
  it("corrects numbers the dev server moved", async () => {
    const moved = compile(CARD, "/work/shop/src/OrderCard.tsx");
    // Vite's additions come before React's transform, so its marks count them and the source does not.
    const code = moved.code.replace(/lineNumber: (\d+)/g, (_, line: string) => `lineNumber: ${Number(line) + 20}`)
      .replace(/^/, `import.meta.hot = __vite__createHotContext("/src/OrderCard.tsx");`);
    const map = JSON.stringify({ ...JSON.parse(moved.map), sources: ["OrderCard.tsx"] });
    const fetchText = server({ "/@fs/work/shop/src/OrderCard.tsx": withInlineMap({ code, map }) });
    const card = fiber(OrderCard, null, { _debugOwner: null });
    const source = { fileName: "/work/shop/src/OrderCard.tsx", lineNumber: 24, columnNumber: 7 };
    const title = fiber("h2", card, { _debugOwner: card, _debugSource: source });
    expect(await settle(createOriginReader({ fetchText }), elementOf(title))).toMatchObject({
      position: { file: "src/OrderCard.tsx", line: 4, column: 8 }, component: "OrderCard", inside: null,
    });
  });

  it("takes the numbers as they are when the file is not served by itself", async () => {
    const card = fiber(OrderCard, null, { _debugOwner: null });
    const title = fiber("h2", card, { _debugOwner: card, _debugSource: { fileName: "/work/shop/src/OrderCard.js", lineNumber: 4, columnNumber: 7 } });
    expect(await settle(createOriginReader({ fetchText: server({}) }), elementOf(title))).toMatchObject({
      position: { file: "/work/shop/src/OrderCard.js", line: 4, column: 8 },
    });
  });
});

describe("createOriginReader when there is nothing to find", () => {
  it("gives null for a production build, whose elements still have a trail", async () => {
    const fetchText = server({});
    const a = fiber(function a() {}, null);
    const element = elementOf(fiber("div", a));
    expect(await settle(createOriginReader({ fetchText }), element)).toBeNull();
    expect(fetchText).not.toHaveBeenCalled();
    expect(readComponentTrail(element)).toMatchObject([{ name: null, path: "div:0" }]);
  });

  it("gives null when the map is missing", async () => {
    const { article } = cardTree();
    expect(await settle(createOriginReader({ fetchText: server({}) }), elementOf(article))).toBeNull();
    expect(await settle(createOriginReader({ fetchText: server({ "/src/OrderCard.tsx": compiled.code }) }), elementOf(article))).toBeNull();
    const linked = `${compiled.code}\n//# sourceMappingURL=gone.map`;
    expect(await settle(createOriginReader({ fetchText: server({ "/src/OrderCard.tsx": linked }) }), elementOf(article))).toBeNull();
  });

  it("never throws on shapes it does not know", async () => {
    const reader = createOriginReader({ fetchText: server({}) });
    const odd: unknown[] = [undefined, 1, {}, { type: {} }, { tag: 5, type: "div", _debugOwner: 7, _debugStack: 9 }, { tag: 5, type: "div", _debugOwner: {}, _debugStack: { stack: 4 } }];
    for (const value of odd) {
      const element = document.createElement("div");
      Object.defineProperty(element, "__reactFiber$odd", { value, enumerable: true });
      expect(await reader.resolve(element)).toBeNull();
      expect(() => readComponentTrail(element)).not.toThrow();
    }
    expect(reader.peek(document.createElement("div"))).toBeNull();
    expect(readComponentTrail(document.createElement("div"))).toBeNull();
  });
});

describe("createOriginReader memory", () => {
  it("loads a module once for all its elements", async () => {
    const fetchText = server({ "/src/OrderCard.tsx": withInlineMap(compiled) });
    const reader = createOriginReader({ fetchText });
    const elements = Array.from({ length: 20 }, () => elementOf(cardTree().title));
    await Promise.all(elements.map((element) => reader.resolve(element)));
    expect(fetchText).toHaveBeenCalledTimes(1);
    expect(reader.peek(elements[3]!)).toBe(reader.peek(elements[3]!));
  });

  it("asks again when the trace or the fiber changes", async () => {
    const reader = createOriginReader({ fetchText: server({ "/src/OrderCard.tsx": withInlineMap(compiled) }) });
    const { title } = cardTree();
    const element = elementOf(title);
    const first = await reader.resolve(element);
    title._debugStack = trace(cardFrame("h2"));
    const second = await reader.resolve(element);
    expect(second).not.toBe(first);
    expect(second).toEqual(first);
    Object.assign(element, { __reactFiber$test: cardTree().title });
    expect(await reader.resolve(element)).not.toBe(second);
  });
});

describe("readComponentTrail", () => {
  it("lists components nearest first, with the way down from each", () => {
    const { title } = cardTree();
    expect(readComponentTrail(elementOf(title))).toMatchObject([
      { name: "OrderCard", keys: [], path: "article:0>h2:0", slot: "0" },
      { name: "App", keys: [], path: "", slot: "0" },
    ]);
    expect(readComponentTrail(elementOf(title), 1)).toHaveLength(1);
  });

  it("counts memo and forwardRef around a component as that component, with its key", () => {
    const memo = { type: { render: OrderCard }, displayName: "Card" };
    const outer = fiber(memo, null, { key: "42", index: 3 });
    const inner = fiber(memo.type, outer);
    expect(readComponentTrail(elementOf(fiber("article", inner)))).toMatchObject([{ name: "Card", keys: ["42"], slot: "key" }]);
  });

  it("tells children of a fragment or list from their neighbours", () => {
    const card = fiber(OrderCard, null);
    const list = fiber("ul", card);
    const direct = fiber("li", list);
    const mapped = fiber("li", fiber(null, list, { tag: 7, index: 1 }));
    expect(readComponentTrail(elementOf(direct))?.[0]?.path).toBe("ul:0>li:0");
    expect(readComponentTrail(elementOf(mapped))?.[0]?.path).toBe("ul:0>li:1.0");
    const item = fiber("a", fiber("li", list, { key: "7", index: 6 }));
    expect(readComponentTrail(elementOf(item))).toMatchObject([{ path: "ul:0>li:key>a:0", keys: ["7"] }]);
  });

  it("reads the version on screen when the element holds the outdated one", () => {
    const card = fiber(OrderCard, null);
    const shown = fiber("li", card, { index: 4 });
    const outdated: ReactFiber = { ...shown, index: 1, alternate: shown };
    shown.alternate = outdated;
    expect(readComponentTrail(elementOf(outdated))?.[0]?.path).toBe("li:4");
  });
});

describe("kinship", () => {
  it("counts the same components from the nearest, and how many of those are the same instances", () => {
    function OtherPage() { return null; }
    const element = (key: string | null, slot: number, page = App) =>
      elementOf(fiber("article", fiber(OrderCard, fiber("main", fiber(page, null)), { key, index: slot })));
    const trail = readComponentTrail(element(null, 0))!;
    expect(kinship(trail, element(null, 0))).toEqual({ code: 2, instances: 2 });
    expect(kinship(trail, element(null, 1))).toEqual({ code: 2, instances: 0 });
    expect(kinship(trail, element(null, 0, OtherPage))).toEqual({ code: 1, instances: 1 });
    expect(kinship(trail, elementOf(fiber("article", fiber(App, null))))).toBeNull();
    expect(kinship(trail, document.createElement("article"))).toBeNull();
    const keyed = readComponentTrail(element("a", 0))!;
    expect(kinship(keyed, element("a", 1))).toEqual({ code: 2, instances: 2 });
    expect(kinship(keyed, element("b", 0))).toEqual({ code: 2, instances: 0 });
  });
});
