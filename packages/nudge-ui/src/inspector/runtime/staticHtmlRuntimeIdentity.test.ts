// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { parseDataSrc } from "../selection/resolveSelection.ts";
import {
  canTagRuntimeSubtree,
  installLazyRuntimeIdentity,
  installStaticHtmlRuntimeIdentity,
  runtimeDomPath,
  isRuntimeCreatedElement,
  isRuntimeGeneratedSource,
  tagRuntimeChildren,
  RUNTIME_UNKNOWN_SOURCE_PREFIX,
} from "./staticHtmlRuntimeIdentity.ts";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.innerHTML = "";
});

async function flushMutations(): Promise<void> {
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  await new Promise<void>((resolve) => queueMicrotask(resolve));
}

describe("static HTML runtime identity", () => {
  it("numbers the elements of different pages apart, and a page the same way each time", () => {
    const number = (page: string) => {
      document.body.innerHTML = "<p>One</p>";
      installStaticHtmlRuntimeIdentity(document, page)();
      return document.querySelector("p")!.dataset.cid;
    };
    expect(number("http://localhost/a.html")).toBe(number("http://localhost/a.html"));
    expect(number("http://localhost/a.html")).not.toBe(number("http://localhost/b.html"));
  });

  it("assigns deterministic document-local pairs while preserving each existing attribute", () => {
    document.body.innerHTML = [
      '<main data-cid="main" data-src="index.html:1:1"><button id="first">First</button></main>',
      '<button data-cid="author-cid">Second</button>',
      '<button data-src="index.html:4:3">Third</button>',
      '<button data-cid="static" data-src="index.html:5:3">Static</button>',
    ].join("");

    dispose = installStaticHtmlRuntimeIdentity();

    const buttons = Array.from(document.querySelectorAll("button"));
    expect(buttons[0]?.getAttribute("data-cid")).toBe("nudge-ui-runtime-1");
    expect(buttons[0]?.getAttribute("data-src")).toBe(`${RUNTIME_UNKNOWN_SOURCE_PREFIX}1`);
    expect(buttons[1]?.getAttribute("data-cid")).toBe("author-cid");
    expect(buttons[1]?.getAttribute("data-src")).toBe(`${RUNTIME_UNKNOWN_SOURCE_PREFIX}2`);
    expect(buttons[2]?.getAttribute("data-cid")).toBe("nudge-ui-runtime-3");
    expect(buttons[2]?.getAttribute("data-src")).toBe("index.html:4:3");
    expect(buttons[3]?.getAttribute("data-cid")).toBe("static");
    expect(buttons[3]?.getAttribute("data-src")).toBe("index.html:5:3");
    expect(parseDataSrc(buttons[0]?.getAttribute("data-src") ?? "")).toBeNull();
    expect(isRuntimeGeneratedSource(buttons[0]?.getAttribute("data-src"))).toBe(true);
    expect(isRuntimeCreatedElement(buttons[1])).toBe(true);
    expect(isRuntimeCreatedElement(buttons[2])).toBe(true);
    expect(isRuntimeCreatedElement(buttons[3])).toBe(false);
  });

  it("marks observer additions runtime-created when either identity attribute is filled", async () => {
    document.body.innerHTML = "<main data-cid='main' data-src='index.html:1:1'></main>";
    dispose = installStaticHtmlRuntimeIdentity();

    const sourceOnly = document.createElement("button");
    sourceOnly.setAttribute("data-src", "author.html:4:2");
    const cidOnly = document.createElement("a");
    cidOnly.setAttribute("data-cid", "author-link");
    document.body.append(sourceOnly, cidOnly);
    await flushMutations();

    expect(sourceOnly.getAttribute("data-src")).toBe("author.html:4:2");
    expect(sourceOnly.getAttribute("data-cid")).toBe("nudge-ui-runtime-1");
    expect(cidOnly.getAttribute("data-cid")).toBe("author-link");
    expect(cidOnly.getAttribute("data-src")).toBe(`${RUNTIME_UNKNOWN_SOURCE_PREFIX}2`);
    expect(isRuntimeCreatedElement(sourceOnly)).toBe(true);
    expect(isRuntimeCreatedElement(cidOnly)).toBe(true);
  });

  it("skips document structure, excluded subtrees, the mount, SVG, and descendants", () => {
    document.body.innerHTML = [
      "<script><button id='script-child'>Script</button></script>",
      "<style>.x { color: red; }</style>",
      "<template><button id='template-child'>Template</button></template>",
      "<noscript><button id='noscript-child'>No script</button></noscript>",
      "<div id='nudge-ui-root'><button id='mount-child'>Mount</button></div>",
      "<svg id='icon'><path id='icon-path'></path><foreignObject><div id='svg-child'>SVG</div></foreignObject></svg>",
      "<article><button id='eligible'>Eligible</button></article>",
    ].join("");

    dispose = installStaticHtmlRuntimeIdentity();

    expect(document.querySelector("#script-child")?.hasAttribute("data-cid") ?? false).toBe(false);
    expect(document.querySelector("#template-child")?.hasAttribute("data-cid") ?? false).toBe(false);
    expect(document.querySelector("#noscript-child")?.hasAttribute("data-cid") ?? false).toBe(false);
    expect(document.querySelector("#mount-child")?.hasAttribute("data-cid") ?? false).toBe(false);
    expect(document.querySelector("#svg-child")?.hasAttribute("data-cid") ?? false).toBe(false);
    expect(document.querySelector("#icon")?.hasAttribute("data-cid") ?? false).toBe(true);
    expect(document.querySelector("#icon-path")?.hasAttribute("data-cid") ?? false).toBe(false);
    expect(document.querySelector("#eligible")?.hasAttribute("data-cid") ?? false).toBe(true);
  });

  it("observes added and replaced subtrees until disposed", async () => {
    document.body.innerHTML = "<main id='content' data-cid='content' data-src='index.html:1:1'><div data-cid='static' data-src='index.html:1:20'></div></main>";
    dispose = installStaticHtmlRuntimeIdentity();

    const content = document.querySelector("#content")!;
    content.replaceChildren(document.createElement("section"));
    await flushMutations();
    const replacement = content.firstElementChild!;
    expect(replacement.getAttribute("data-cid")).toBe("nudge-ui-runtime-1");
    expect(replacement.getAttribute("data-src")).toBe(`${RUNTIME_UNKNOWN_SOURCE_PREFIX}1`);

    dispose();
    const afterDispose = document.createElement("button");
    content.append(afterDispose);
    await flushMutations();
    expect(afterDispose.hasAttribute("data-cid")).toBe(false);
  });
});

describe("lazy runtime identity", () => {
  it("tags only the pointer target, its ancestors, siblings, and two levels of descendants", () => {
    document.body.innerHTML = [
      "<main><section><div id=\"target\"><p><span><em>deep</em></span></p></div><nav>sibling</nav></section>",
      "<aside>untouched</aside></main>",
    ].join("");
    dispose = installLazyRuntimeIdentity();

    document.getElementById("target")!.dispatchEvent(new Event("pointerover", { bubbles: true }));

    const tagged = (selector: string): boolean => document.querySelector(selector)!.hasAttribute("data-cid");
    expect(["main", "section", "#target", "nav", "p", "span"].every(tagged)).toBe(true);
    expect(tagged("em")).toBe(false);
    expect(tagged("aside")).toBe(false);
  });

  it("tags an SVG root when the pointer lands on one of its paths", () => {
    document.body.innerHTML = "<main><svg id=\"icon\"><path id=\"path\"></path></svg></main>";
    dispose = installLazyRuntimeIdentity();

    document.getElementById("path")!.dispatchEvent(new Event("pointerover", { bubbles: true }));

    expect(document.getElementById("icon")!.hasAttribute("data-cid")).toBe(true);
    expect(document.getElementById("path")!.hasAttribute("data-cid")).toBe(false);
  });

  it("tags the children of a subtree a surface reveals, one level per request", () => {
    document.body.innerHTML = "<main id=\"main\"><section><p>copy</p></section></main>";
    dispose = installLazyRuntimeIdentity();
    const main = document.getElementById("main")!;
    const section = main.firstElementChild!;

    tagRuntimeChildren(main);
    expect(section.hasAttribute("data-cid")).toBe(true);
    expect(section.firstElementChild!.hasAttribute("data-cid")).toBe(false);

    tagRuntimeChildren(section);
    expect(section.firstElementChild!.hasAttribute("data-cid")).toBe(true);
  });

  it("leaves a page alone when no lazy installer owns it", () => {
    document.body.innerHTML = "<main id=\"main\"><section></section></main>";
    const main = document.getElementById("main")!;

    expect(canTagRuntimeSubtree(main)).toBe(false);
    tagRuntimeChildren(main);
    expect(document.querySelector("section")!.hasAttribute("data-cid")).toBe(false);
  });

  it("leaves the stand-in for emptied text without an identity", () => {
    document.body.innerHTML = "<p id=\"copy\"><span data-empty-text=\"text-1\"></span></p>";
    dispose = installLazyRuntimeIdentity();
    tagRuntimeChildren(document.getElementById("copy")!);
    expect(document.querySelector("span")!.hasAttribute("data-cid")).toBe(false);
  });

  it("stops offering on-demand identity once the installer is disposed", () => {
    document.body.innerHTML = "<main id=\"main\"></main>";
    dispose = installLazyRuntimeIdentity();
    const main = document.getElementById("main")!;
    expect(canTagRuntimeSubtree(main)).toBe(true);

    dispose();
    dispose = null;
    expect(canTagRuntimeSubtree(main)).toBe(false);
  });
});

describe("runtime DOM path", () => {
  it("describes the element by its nearest ancestors and stops at an id", () => {
    document.body.innerHTML = [
      "<div id=\"app\"><main data-testid=\"hero\" class=\"card a b c d\">",
      "<button class=\"ds-b1394h10c\">Go</button></main></div>",
    ].join("");

    expect(runtimeDomPath(document.querySelector("button")!))
      .toBe("div#app > main[data-testid=\"hero\"].card.a.b > button.ds-b1394h10c");
  });
});
