// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, memo, type ReactElement, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { REACT_RENDERER_CAPTURE_SCRIPT } from "../componentSemantics/react/rendererCaptureScript.ts";
import { createPackageOriginReader } from "./packageOrigin.ts";
import { installSourceMarks, type SourceMarks } from "./sourceMarks.ts";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let client: typeof import("react-dom/client");
let renderToString: typeof import("react-dom/server").renderToString;

beforeAll(async () => {
  new Function(REACT_RENDERER_CAPTURE_SCRIPT)();
  client = await import("react-dom/client");
  ({ renderToString } = await import("react-dom/server"));
});

// An installed package: nothing in it has a position.
const Label = memo(({ children }: { children?: ReactNode }) => createElement("span", null, children));
const icon = createElement("svg", { className: "icon" });
const Button = ({ children }: { children?: ReactNode }) => createElement("button", null, icon, createElement(Label, null, children));
const Card = ({ title }: { title: string }) =>
  createElement("article", null, createElement("h3", null, title), createElement(Button, null, "Open"), createElement(Button, null, "Share"));

/** A tag in the user's code, with what the build step writes on it. */
const tag = (type: unknown, name: string, position: string, props: object = {}, ...children: ReactNode[]): ReactElement =>
  createElement(type as "div", { ...props, "data-cid": name, "data-src": `src/Page.tsx:${position}` } as object, ...children);

describe("elements that an installed package draws", () => {
  let host: HTMLElement;
  let root: Root;
  let marks: SourceMarks | undefined;

  const install = () => { marks = installSourceMarks(document, { reader: createPackageOriginReader() }); };
  const render = (page: ReactNode) => act(async () => root.render(page));
  const mark = (selector: string): string | null => {
    const element = host.querySelector(selector)!;
    return element.hasAttribute("data-src") ? `${element.getAttribute("data-cid")} @ ${element.getAttribute("data-src")}` : null;
  };

  beforeEach(() => {
    host = document.body.appendChild(document.createElement("div"));
    root = client.createRoot(host);
  });

  afterEach(async () => {
    marks?.dispose();
    await act(async () => root.unmount());
    host.remove();
  });

  it("get the place of the tag in the user's code that they come from", async () => {
    install();
    await render(tag("main", "Page", "3:6", {}, tag(Card, "Card", "4:8", { title: "Plan" }), tag(Button, "Button", "5:8", {}, "Save")));
    expect(mark("main")).toBe("Page @ src/Page.tsx:3:6");
    expect(mark("article")).toBe("<Card> @ src/Page.tsx:4:8");
    expect(mark("h3")).toBe("<Card> › h3 @ src/Page.tsx:4:8");
    expect(mark("button:nth-of-type(1) span")).toBe("<Card> › button:1>span:1 @ src/Page.tsx:4:8");
    expect(mark("button:nth-of-type(2) span")).toBe("<Card> › button:2>span:1 @ src/Page.tsx:4:8");
    expect(mark("main > button")).toBe("<Button> @ src/Page.tsx:5:8");
    expect(mark("main > button span")).toBe("<Button> › span:1 @ src/Page.tsx:5:8");
  });

  it("get it when they were on the page first", async () => {
    await render(tag(Card, "Card", "4:8", { title: "Plan" }));
    expect(mark("h3")).toBeNull();
    install();
    await vi.waitFor(() => expect(mark("h3")).toBe("<Card> › h3 @ src/Page.tsx:4:8"));
  });

  it("follow their tag when a save moves it, by the time React has rendered", async () => {
    const page = (line: number) => tag(Button, "Button", `${line}:8`, {}, "Save");
    install();
    await render(page(5));
    const label = host.querySelector("span")!;
    await render(page(7));
    expect(host.querySelector("span")).toBe(label);
    expect(mark("button")).toBe("<Button> @ src/Page.tsx:7:8");
    expect(mark("span")).toBe("<Button> › span:1 @ src/Page.tsx:7:8");
    await render(page(7));
    await render(page(9));
    expect(mark("span")).toBe("<Button> › span:1 @ src/Page.tsx:9:8");
  });

  it("change with the tag when the app shows another one in the same spot", async () => {
    const page = (open: boolean) => createElement("div", null, open ? tag(Button, "Button", "5:8", {}, "Close") : tag(Button, "Button", "6:8", {}, "Open"));
    install();
    await render(page(false));
    expect(mark("button")).toBe("<Button> @ src/Page.tsx:6:8");
    await render(page(true));
    expect(mark("button")).toBe("<Button> @ src/Page.tsx:5:8");
  });

  it("belong to the component they were put into when they were made outside any", async () => {
    install();
    await render(createElement("div", null, tag(Button, "Button", "5:8"), tag("p", "Page", "6:8", {}, icon)));
    expect(mark("button .icon")).toBe("<Button> › svg @ src/Page.tsx:5:8");
    expect(mark("p .icon")).toBeNull();
  });

  it("get theirs on a server-rendered page once React has taken it over, and not before", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const page = tag("main", "Page", "3:6", {}, tag(Card, "Card", "4:8", { title: "Plan" }));
    const served = document.body.appendChild(document.createElement("div"));
    served.innerHTML = renderToString(page);
    install();
    await Promise.resolve();
    const title = served.querySelector("h3")!;
    expect(title.hasAttribute("data-src")).toBe(false);
    let hydrated!: Root;
    await act(async () => { hydrated = client.hydrateRoot(served, page); });
    expect(served.querySelector("h3")).toBe(title);
    expect(title.getAttribute("data-src")).toBe("src/Page.tsx:4:8");
    expect(errors).not.toHaveBeenCalled();
    await act(async () => hydrated.unmount());
    served.remove();
    errors.mockRestore();
  });
});
