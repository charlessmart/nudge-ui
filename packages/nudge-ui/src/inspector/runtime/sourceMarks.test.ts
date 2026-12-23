// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CodeVersion, ShownCode } from "./codeVersions.ts";
import type { ElementOrigin, OriginReader } from "./reactOrigin.ts";
import { applyRuntimeIdentityClaims, disposeRuntimeIdentityClaims } from "./runtimeIdentityClaims.ts";
import { packagePartOf } from "./packagePart.ts";
import { installSourceMarks, markFor, type SourceMarks, type SourceMarksOptions } from "./sourceMarks.ts";
import { sourceMarkOf } from "./staticHtmlRuntimeIdentity.ts";

const FILE = "src/Page.tsx";
const BEFORE = [
  "export function Page() {",
  "  return <main>",
  "    <h1>Title</h1>",
  "    <p>One</p>",
  "    <p>Two</p>",
  "  </main>;",
  "}",
];
/** Two lines above everything, so each tag is two lines further down. */
const AFTER = [...BEFORE.slice(0, 1), "  const open = true;", "  useEffect(track);", ...BEFORE.slice(1)];

const written = (line: number, column: number, lines: readonly string[], inside: ElementOrigin["inside"] = null): ElementOrigin =>
  ({ position: { file: FILE, line, column }, component: "Page", inside, lines });

/** Stands in for React: what drew the element with each id. */
let origins: Record<string, ElementOrigin>;
let marks: SourceMarks;

function start(options: Omit<SourceMarksOptions, "reader"> = {}): void {
  const peek = (element: Element) => origins[element.id] ?? null;
  const reader: OriginReader = { peek, resolve: async (element) => peek(element) };
  marks = installSourceMarks(document, { reader, ...options });
}

const element = (id: string): HTMLElement => document.getElementById(id)!;
const mark = (id: string): string => `${element(id).getAttribute("data-cid")} @ ${element(id).getAttribute("data-src")}`;
/** What happens when somebody returns from their editor. */
const saved = (): void => marks.lookAgain();

beforeEach(() => {
  document.body.innerHTML = `<main id="main"><h1 id="title">Title</h1><p id="one">One</p><p id="two">Two</p></main>`;
  origins = { main: written(2, 11, BEFORE), title: written(3, 6, BEFORE), one: written(4, 6, BEFORE), two: written(5, 6, BEFORE) };
});

afterEach(() => {
  marks.dispose();
  disposeRuntimeIdentityClaims(document);
});

describe("source marks", () => {
  it("name the component and the place in the code", async () => {
    const onMarked = vi.fn();
    start({ onMarked });
    await vi.waitFor(() => expect(onMarked).toHaveBeenCalledOnce());
    expect(mark("title")).toBe("Page @ src/Page.tsx:3:6");
    expect(onMarked.mock.calls[0]![0]).toEqual(new Set(["main", "title", "one", "two"].map(element)));
  });

  it("name the parts of a package component after it", () => {
    const partOf = (path: string) => markFor(written(4, 6, BEFORE, { component: "TextArea", path })).cid;
    expect(partOf("div:0")).toBe("<TextArea>");
    expect(partOf("div:0>textarea:0")).toBe("<TextArea> › textarea");
    expect(partOf("div:0>span:0>svg:1")).toBe("<TextArea> › span>svg:1");
    expect(partOf("ul:0>li:key>a:0")).toBe("<TextArea> › li>a");
    expect(packagePartOf("<TextArea>")).toEqual({ component: "TextArea", part: null });
    expect(packagePartOf("<TextArea> › span>svg:1")).toEqual({ component: "TextArea", part: "span>svg:1" });
    expect(packagePartOf("TextArea")).toBeNull();
  });

  it("reach new elements before the page paints them", async () => {
    start();
    await vi.waitFor(() => expect(mark("two")).toContain(FILE));
    origins.late = written(5, 6, BEFORE);
    element("main").insertAdjacentHTML("beforeend", `<div><p id="late">Late</p></div>`);
    await Promise.resolve();
    expect(mark("late")).toBe("Page @ src/Page.tsx:5:6");
  });

  it("leave alone what the build step wrote, and an id that an edit looks for", async () => {
    element("title").setAttribute("data-cid", "Heading");
    element("title").setAttribute("data-src", "src/Heading.tsx:9:9");
    const claimed = { cid: "nudge-ui-runtime-abc-1", src: "nudge-ui:unknown:abc-1", tagName: "p", text: "One", props: null, ariaLabel: null, domPath: null, elementId: "one", trail: null };
    applyRuntimeIdentityClaims(document, [claimed]);
    element("two").setAttribute("data-cid", "nudge-ui-runtime-abc-2");
    element("two").setAttribute("data-src", "nudge-ui:unknown:abc-2");
    start();
    await vi.waitFor(() => expect(mark("main")).toContain(FILE));
    expect(mark("title")).toBe("Heading @ src/Heading.tsx:9:9");
    expect(mark("one")).toBe("nudge-ui-runtime-abc-1 @ nudge-ui:unknown:abc-1");
    expect(mark("two")).toBe("Page @ src/Page.tsx:5:6");
  });

  it("follow the elements when the code changes, and have done so by the time the edits have to", async () => {
    let changed: readonly ShownCode[] = [];
    let seen = "";
    start({ onChanged: (files) => { changed = files; seen = mark("title"); } });
    await vi.waitFor(() => expect(mark("two")).toContain(FILE));
    origins = { main: written(4, 11, AFTER), title: written(5, 6, AFTER), one: written(6, 6, AFTER), two: written(7, 6, AFTER) };
    saved();
    await vi.waitFor(() => expect(changed).toHaveLength(1));
    expect(seen).toBe("Page @ src/Page.tsx:5:6");
    const [{ path, version, replaced }] = changed as [ShownCode];
    expect({ path, before: replaced!.text, after: version.text }).toEqual({ path: FILE, before: BEFORE, after: AFTER });
    expect(Object.fromEntries(replaced!.seen)).toEqual({
      "src/Page.tsx:2:11": "src/Page.tsx:4:11", "src/Page.tsx:3:6": "src/Page.tsx:5:6",
      "src/Page.tsx:4:6": "src/Page.tsx:6:6", "src/Page.tsx:5:6": "src/Page.tsx:7:6",
    });
  });

  it("are all about the same version, also for an element that newer code has just made anew", async () => {
    const seen: string[] = [];
    start({ onChanged: () => seen.push(mark("again")) });
    await vi.waitFor(() => expect(mark("two")).toContain(FILE));
    origins = { again: written(5, 6, AFTER) };
    element("main").outerHTML = `<main id="main"><h1 id="again">Title</h1></main>`;
    await Promise.resolve();
    expect(mark("again")).toBe("Page @ src/Page.tsx:3:6");
    await vi.waitFor(() => expect(seen).toEqual(["Page @ src/Page.tsx:5:6"]));
  });

  it("start from the code that the edits are about when that changed while Nudge was closed", async () => {
    const changed: ShownCode[] = [];
    start({ onChanged: (files) => changed.push(...files) });
    origins = { title: written(5, 6, AFTER) };
    expect(marks.meet([[FILE, { text: BEFORE, since: 1 }]])).toBe(false);
    element("title").replaceWith(Object.assign(document.createElement("h1"), { id: "title" }));
    await Promise.resolve();
    expect(mark("title")).toBe("Page @ src/Page.tsx:3:6");
    await vi.waitFor(() => expect(changed).toMatchObject([{ path: FILE, version: { text: AFTER }, replaced: { text: BEFORE, seen: [] } }]));
    expect(mark("title")).toBe("Page @ src/Page.tsx:5:6");
  });

  it("say so when the edits turn out to be about older code than the page has", async () => {
    const onChanged = vi.fn();
    origins = { title: written(5, 6, AFTER) };
    start({ onChanged });
    await vi.waitFor(() => expect(mark("title")).toContain(FILE));
    expect(marks.meet([[FILE, { text: BEFORE, since: 1 }]])).toBe(false);
    expect(onChanged).toHaveBeenCalledOnce();
    expect(onChanged.mock.calls[0]![0]).toMatchObject([{ path: FILE, version: { text: AFTER }, replaced: { text: BEFORE } }]);
    expect(mark("title")).toBe("Page @ src/Page.tsx:5:6");
  });

  it("go along when another page has seen newer code first, and stay when it gets here", async () => {
    const onChanged = vi.fn();
    start({ onChanged });
    await vi.waitFor(() => expect(mark("two")).toContain(FILE));
    const newer: CodeVersion = { text: [...AFTER], since: Date.now() + 5 };
    expect(marks.meet([[FILE, newer]])).toBe(true);
    expect(mark("title")).toBe("Page @ src/Page.tsx:5:6");
    // The page itself still runs the older code for a moment, and makes another element with it.
    origins.late = written(5, 6, BEFORE);
    element("main").insertAdjacentHTML("beforeend", `<p id="late">Late</p>`);
    await Promise.resolve();
    expect(mark("late")).toBe("Page @ src/Page.tsx:7:6");
    origins = { main: written(4, 11, AFTER), title: written(5, 6, AFTER), one: written(6, 6, AFTER), two: written(7, 6, AFTER), late: written(7, 6, AFTER) };
    saved();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(["title", "two", "late"].map(mark)).toEqual(["Page @ src/Page.tsx:5:6", "Page @ src/Page.tsx:7:6", "Page @ src/Page.tsx:7:6"]);
    expect(onChanged).not.toHaveBeenCalled();
    expect(marks.shown([FILE, "src/Other.tsx"])).toEqual([{ path: FILE, version: newer }]);
  });

  it("leave an element without a place when its code is gone, so that no edit takes it for another", async () => {
    start();
    await vi.waitFor(() => expect(mark("two")).toContain(FILE));
    marks.meet([[FILE, { text: BEFORE.filter((line) => !line.includes("One")), since: Date.now() + 5 }]]);
    expect(mark("one")).toBe("Page @ src/Page.tsx:0:4006");
    expect(mark("two")).toBe("Page @ src/Page.tsx:4:6");
  });

  it("change with an element that the app reuses, which is no change of the code", async () => {
    const onChanged = vi.fn();
    start({ onChanged });
    await vi.waitFor(() => expect(mark("two")).toContain(FILE));
    origins.one = written(5, 6, BEFORE);
    element("one").className = "second";
    await Promise.resolve();
    expect(mark("one")).toBe("Page @ src/Page.tsx:5:6");
    expect(sourceMarkOf(element("one"))).toEqual({ cid: "Page", src: "src/Page.tsx:5:6" });
    expect(onChanged).not.toHaveBeenCalled();
  });
});
