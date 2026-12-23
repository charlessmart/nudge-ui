import { describe, expect, it } from "vitest";
import { findPlace, movedPosition } from "./codeVersions.ts";

const BEFORE = `import { Avatar } from "./Avatar";

export function Card({ user }) {
  return (
    <div>
      <h2 className="name">{user.name}</h2>
      <div>
        <Avatar user={user} />
      </div>
      <p className="bio">{user.bio}</p>
      <p className="mail">{user.mail}</p>
      <ul>
        <li><a href="/one">One</a></li>
        <li><a href="/two">Two</a></li>
      </ul>
    </div>
  );
}`;

/** Finds a tag by what follows it, so the tests can say which element they mean. */
function placeOf(code: string, start: string): string {
  const lines = code.split("\n");
  const row = lines.findIndex((line) => line.includes(start));
  if (row < 0 || lines.some((line, at) => at > row && line.includes(start))) throw new Error(`Not in there once: ${start}`);
  return `Card.tsx:${row + 1}:${lines[row]!.indexOf(start) + 2}`;
}

function follow(start: string, after: string, seen?: ReadonlyMap<string, string>): string | null {
  return movedPosition(placeOf(BEFORE, start), { before: BEFORE.split("\n"), after: after.split("\n"), seen });
}

describe("following a place through a change of the code", () => {
  it("goes along with lines that are added and removed around it", () => {
    const after = BEFORE.replace(`import`, `import { useState } from "react";\nimport`)
      .replace(`  return (`, `  const [open] = useState(false);\n\n  return (`)
      .replace(/ {6}<p className="bio".*\n/, "");
    for (const start of [`<h2 className="name"`, `<Avatar user`, `<p className="mail"`, `<a href="/two"`]) {
      expect(follow(start, after), start).toBe(placeOf(after, start));
    }
  });

  it("goes along when it gets a wrapper, and with it another indentation", () => {
    const after = BEFORE.replace(/( {6})(<h2.*)\n/, `$1<header>\n$1  $2\n$1</header>\n`);
    expect(follow(`<h2 className="name"`, after)).toBe(placeOf(after, `<h2 className="name"`));
    expect(follow(`<Avatar user`, after)).toBe(placeOf(after, `<Avatar user`));
  });

  it("recognises an element whose own line was rewritten, also over several lines", () => {
    const after = BEFORE.replace(`import`, `import { useState } from "react";\nimport`)
      .replace(`<h2 className="name">`, `<h2\n        className="name large"\n        id="name"\n      >`)
      .replace(`<li><a href="/two">Two`, `<li className="last"><a href="/three">Three`);
    expect(follow(`<h2 className="name"`, after)).toBe(placeOf(after, `<h2`));
    expect(follow(`<a href="/two"`, after)).toBe(placeOf(after, `<a href="/three"`));
  });

  it("tells lines that say the same apart by what is around them", () => {
    const after = BEFORE.replace(`      <div>\n        <Avatar`, `      <div>\n        <Badge />\n      </div>\n      <div>\n        <Avatar`);
    const [inner] = [BEFORE.split("\n").findIndex((line) => line === "      <div>") + 1];
    expect(movedPosition(`Card.tsx:${inner}:8`, { before: BEFORE.split("\n"), after: after.split("\n") })).toBe(`Card.tsx:${inner + 3}:8`);
  });

  it("finds what was cut and pasted elsewhere, with the lines that say little by themselves", () => {
    const block = `      <div>\n        <Avatar user={user} />\n      </div>\n`;
    const after = BEFORE.replace(block, "").replace(`      </ul>\n`, `      </ul>\n${block}`);
    expect(follow(`<Avatar user`, after)).toBe(placeOf(after, `<Avatar user`));
    const inner = BEFORE.split("\n").findIndex((line) => line === "      <div>") + 1;
    expect(movedPosition(`Card.tsx:${inner}:8`, { before: BEFORE.split("\n"), after: after.split("\n") }))
      .toBe(`Card.tsx:${after.split("\n").findIndex((line) => line === "      <div>") + 1}:8`);
    expect(follow(`<p className="bio"`, after)).toBe(placeOf(after, `<p className="bio"`));
  });

  it("follows the code of two elements that traded places, whatever the page did with its elements", () => {
    const [bio, mail] = [`      <p className="bio">{user.bio}</p>\n`, `      <p className="mail">{user.mail}</p>\n`];
    const after = BEFORE.replace(bio + mail, mail + bio);
    const reused = new Map([[placeOf(BEFORE, `<p className="bio"`), placeOf(BEFORE, `<p className="bio"`)]]);
    expect(follow(`<p className="bio"`, after, reused)).toBe(placeOf(after, `<p className="bio"`));
    expect(follow(`<p className="mail"`, after)).toBe(placeOf(after, `<p className="mail"`));
  });

  it("says so when an element is gone or could be one of several, unless the page has seen where it went", () => {
    const after = BEFORE.replace(/ {6}<p className="bio".*\n {6}<p className="mail".*\n/, `      <p>{user.about}</p>\n`);
    expect(follow(`<p className="bio"`, after)).toBeNull();
    expect(follow(`<p className="bio"`, after, new Map([[placeOf(BEFORE, `<p className="bio"`), placeOf(after, `<p>`)]]))).toBe(placeOf(after, `<p>`));
    expect(follow(`<Avatar user`, BEFORE.replace(/ {8}<Avatar.*\n/, ""))).toBeNull();
  });

  it("follows other places than tags", () => {
    const before = ["const icon = 1;", "  {renderIcon(user)}", "  {renderIcon(team)}"];
    expect(findPlace(before, ["// new", ...before], { line: 2, column: 4 })).toEqual({ line: 3, column: 4, unchanged: true });
    expect(findPlace(before, [before[0]!, "  <b>{renderIcon(user, 2)}</b>", "  {renderIcon(team, 2)}"], { line: 2, column: 4 }))
      .toEqual({ line: 2, column: 7, unchanged: false });
  });

  it("compares large files quickly", () => {
    const before = Array.from({ length: 12_000 }, (_, row) => row % 3 === 0 ? "  <div>" : `    <Row id="${row}" />`);
    const after = ["// one", ...before.slice(0, 6_000), "  <Added />", ...before.slice(6_000), "// end"];
    const started = performance.now();
    expect(findPlace(before, after, { line: 11_999, column: 6 })).toEqual({ line: 12_001, column: 6, unchanged: true });
    expect(performance.now() - started).toBeLessThan(400);
  });
});
