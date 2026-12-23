import { describe, expect, it } from "vitest";
import { createSiteTracker, LOST_LINE } from "./siteMoves.ts";

const unmark = (source: string) => source.replace(/<@([a-z]+)\d* /g, "<$1 ");

/** `<@li2 …>` is an `li` element the test calls "li2". */
function marked(source: string): { code: string; at: Map<string, string> } {
  const at = new Map<string, string>();
  for (const match of source.matchAll(/<@(\w+) /g)) {
    const lines = `${unmark(source.slice(0, match.index))}<`.split("\n");
    at.set(match[1]!, `${lines.length}:${lines.at(-1)!.length + 1}`);
  }
  return { code: unmark(source), at };
}

const component = (body: string) => `export function List() {\n  return (\n${body}\n  );\n}\n`;

/** Names where every marked element went: another mark, "lost", or an unmarked position. */
function follow(before: string, after: string): Record<string, string> {
  const from = marked(component(before));
  const to = marked(component(after));
  const tracker = createSiteTracker();
  tracker.seed("a.tsx", from.code);
  const moves = tracker.update("a.tsx", to.code);
  const names = new Map([...to.at].map(([name, position]) => [position, name]));
  return Object.fromEntries([...from.at].map(([name, position]) => {
    const next = moves.get(position) ?? position;
    return [name, next.startsWith(`${LOST_LINE}:`) ? "lost" : names.get(next) ?? next];
  }));
}

describe("following elements through a file change", () => {
  it("follows every element below an added line", () => {
    expect(follow(
      `<@ul id="l">\n<@li1 className="x">One</li>\n<@li2 className="x">Two</li>\n</ul>`,
      `<@ul id="l">\n<p>New</p>\n<@li1 className="x">One</li>\n<@li2 className="x">Two</li>\n</ul>`,
    )).toEqual({ ul: "ul", li1: "li1", li2: "li2" });
  });

  it("follows an element into a new wrapper", () => {
    expect(follow(
      `<@main id="m"><@header a="1">Title</header><@p a="1">Text</p></main>`,
      `<@main id="m">\n<div>\n<@header a="1">Title</header>\n<@p a="1">Text</p>\n</div>\n</main>`,
    )).toEqual({ main: "main", header: "header", p: "p" });
  });

  it("follows the old root when a new root wraps it", () => {
    expect(follow(
      `<@div1 className="card"><@p a="1">Text</p></div>`,
      `<div>\n<@div1 className="card"><@p a="1">Text</p></div>\n</div>`,
    )).toEqual({ div1: "div1", p: "p" });
  });

  it("follows siblings that change order", () => {
    expect(follow(
      `<@ul id="l"><@li1 a="1">One</li><@li2 a="1">Two</li><@li3 a="1">Three</li></ul>`,
      `<@ul id="l"><@li3 a="1">Three</li><@li1 a="1">One</li><@li2 a="1">Two</li></ul>`,
    )).toEqual({ ul: "ul", li1: "li1", li2: "li2", li3: "li3" });
  });

  it("matches identical siblings by position while their number stays the same", () => {
    expect(follow(
      `<@ul id="l"><@li1 a="1"/><@li2 a="1"/></ul>`,
      `<>\n<p>New</p>\n<@ul id="l">\n<@li1 a="1"/>\n<@li2 a="1"/></ul></>`,
    )).toEqual({ ul: "ul", li1: "li1", li2: "li2" });
  });

  it("does not guess between identical siblings when one was removed", () => {
    expect(follow(
      `<@ul id="l">\n<@li1 a="1"/>\n<@li2 a="1"/>\n<@li3 a="1"/></ul>`,
      `<@ul id="l">\n\n<li a="1"/>\n<li a="1"/></ul>`,
    )).toMatchObject({ ul: "ul", li1: "lost" });
  });

  it("keeps the original when a copy is pasted after it", () => {
    expect(follow(
      `<@ul id="l">\n<@li1 a="1">One</li>\n</ul>`,
      `<@ul id="l">\n<@li1 a="1">One</li>\n<li a="1">One</li>\n</ul>`,
    )).toEqual({ ul: "ul", li1: "li1" });
  });

  it("follows an element whose own attributes or text were edited", () => {
    expect(follow(
      `<@ul id="l"><@li1 a="1">One</li><@li2 a="1">Two</li></ul>`,
      `<@ul id="l"><@li1 a="2">One</li>\n<@li2 a="1">Second</li></ul>`,
    )).toEqual({ ul: "ul", li1: "li1", li2: "li2" });
  });

  it("never leaves a deleted element's position to the sibling that took its place", () => {
    expect(follow(
      `<@ul id="l">\n<@li1 a="1">One</li>\n<@li2 a="1">Two</li>\n</ul>`,
      `<@ul id="l">\n<@li2 a="1">Two</li>\n</ul>`,
    )).toEqual({ ul: "ul", li1: "lost", li2: "li2" });
  });

  it("does not take a new sibling at the other end for the one that was deleted", () => {
    expect(follow(
      `<@ul id="l"><@li1 a="1">One</li><@li2 a="1">Two</li></ul>`,
      `<@ul id="l"><@li2 a="1">Two</li><li a="1">Three</li></ul>`,
    )).toEqual({ ul: "ul", li1: "lost", li2: "li2" });
  });

  it("keeps the last version that parsed when a save is half finished", () => {
    const tracker = createSiteTracker();
    tracker.seed("a.tsx", component("<p>Text</p>"));
    expect(tracker.update("a.tsx", component("<p>Text</p"))).toEqual(new Map());
    expect(tracker.update("a.tsx", `\n${component("<p>Text</p>")}`)).toEqual(new Map([["3:2", "4:2"]]));
  });

  it("finds a deleted element again when it comes back", () => {
    const tracker = createSiteTracker();
    const full = component("<ul>\n<li>One</li>\n<li>Two</li>\n</ul>");
    tracker.seed("a.tsx", full);
    const removed = tracker.update("a.tsx", component("<ul>\n<li>Two</li>\n</ul>"));
    const lost = removed.get("4:2")!;
    expect(lost).toMatch(new RegExp(`^${LOST_LINE}:`));
    expect(tracker.update("a.tsx", full).get(lost)).toBe("4:2");
  });

  it("reports nothing for a file it has not seen", () => {
    expect(createSiteTracker().update("a.tsx", component("<p>Text</p>"))).toEqual(new Map());
  });
});
