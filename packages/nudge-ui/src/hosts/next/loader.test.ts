import { afterEach, describe, expect, it } from "vitest";
import {
  directivePrologueEnd,
  instrumentRootLayout,
  transformNextModuleSource,
} from "./loader.ts";

const ROOT = "/project";

function transform(source: string, moduleId: string) {
  return transformNextModuleSource(source, moduleId, { root: ROOT });
}

describe("NEXT_PHASE production-build guard", () => {
  const ORIGINAL_PHASE = process.env.NEXT_PHASE;

  afterEach(() => {
    if (ORIGINAL_PHASE === undefined) delete process.env.NEXT_PHASE;
    else process.env.NEXT_PHASE = ORIGINAL_PHASE;
  });

  it("skips every transform during phase-production-build (ADR-0002)", () => {
    process.env.NEXT_PHASE = "phase-production-build";
    expect(
      transform('"use client";\nexport function A() { return <div/>; }\n', `${ROOT}/src/A.tsx`),
    ).toBeNull();
    expect(
      instrumentRootLayout('export default function L(){return <html><body></body></html>;}'),
    ).not.toBeNull();
  });

  it("transforms when the phase is the development server", () => {
    process.env.NEXT_PHASE = "phase-development-server";
    expect(
      transform("export function A() { return <div/>; }\n", `${ROOT}/src/A.tsx`),
    ).not.toBeNull();
  });
});

describe("transformNextModuleSource — exclusions and extensions", () => {
  it("returns null for non-JSX TypeScript and JavaScript sources", () => {
    expect(transform("export const answer = 42;\n", `${ROOT}/src/answer.ts`)).toBeNull();
    expect(transform("export const answer = 42;\n", `${ROOT}/src/answer.js`)).toBeNull();
    expect(transform("export default 1;\n", `${ROOT}/src/answer.mts`)).toBeNull();
  });

  it("rejects excluded directories before any parsing", () => {
    expect(
      transform("export function A() { return <div/>; }\n", `${ROOT}/node_modules/pkg/A.tsx`),
    ).toBeNull();
    expect(
      transform("export function A() { return <div/>; }\n", `${ROOT}/.next/server/A.tsx`),
    ).toBeNull();
  });

  it("preserves source bytes when nothing matches a JSX module", () => {
    const source = "const value: string = 'no components here';\n";
    expect(transform(source, `${ROOT}/src/plain.tsx`)).toBeNull();
  });
});

describe("transformNextModuleSource — identity injection", () => {
  it("injects data-cid/data-src into host elements with project-relative sources", () => {
    const result = transform(
      "export function Card() {\n  return <main><p>Hello</p></main>;\n}\n",
      `${ROOT}/src/app/Card.tsx`,
    );

    expect(result).not.toBeNull();
    expect(result!.code).toContain('data-cid="Card"');
    expect(result!.code).toContain('data-src="src/app/Card.tsx:2:11"');
    expect(result!.map).not.toBeNull();
    expect(result!.layoutInstrumented).toBe(false);
  });

  it("handles fragments and sibling adjacency", () => {
    const result = transform(
      "export function Row() {\n  return <>\n<span>Left</span><span>Right</span>\n</>;\n}\n",
      `${ROOT}/src/Row.tsx`,
    );

    expect(result).not.toBeNull();
    expect((result!.code.match(/data-src=/g) ?? []).length).toBe(2);
  });

  it("survives type-argument JSX lookalikes", () => {
    const result = transform(
      "function f<T extends object>() { return null; }\nexport const ok = f<{ a: string }>;\nexport function Page() { return <section/>; }\n",
      `${ROOT}/src/Page.tsx`,
    );

    expect(result).not.toBeNull();
    expect(result!.code).toContain('data-cid="Page"');
  });
});

describe("transformNextModuleSource — components", () => {
  const BUTTON =
    '"use client";\nfunction Chip({ label }: { label: string }) { return <b>{label}</b>; }\n'
    + 'export function Button() { return <button><Chip label="hi" /></button>; }\n';

  it("tells the page about the components of a module, whether or not it says it is for the client", () => {
    for (const source of [BUTTON, BUTTON.replace('"use client";\n', "")]) {
      const { code } = transform(source, `${ROOT}/src/Button.tsx`)!;

      expect(code).toContain('.push(["src/Button.tsx",{"Chip":"src/Button#Chip"},[[');
      expect(code).toContain('data-cid="Button"');
      expect(code).not.toContain("import ");
    }
  });

  it("keeps a directive first and every line where it was", () => {
    const { code } = transform(BUTTON, `${ROOT}/src/Button.tsx`)!;

    expect(code.split("\n").slice(0, 2)).toEqual([
      '"use client";',
      expect.stringMatching(/^function Chip\(.*<b data-cid="Chip" data-src="src\/Button\.tsx:2:\d+"/),
    ]);
  });

  it("only marks the elements outside an Adapter-owned source scope", () => {
    const result = transformNextModuleSource(
      BUTTON,
      "/workspace/packages/unowned/Button.tsx",
      { root: ROOT, instrumentComponents: false },
    );

    expect(result!.code).toContain('data-cid="Button"');
    expect(result!.code).not.toContain("__nudgeUiCallsites");
  });
});

describe("instrumentRootLayout", () => {
  const LAYOUT_ID = `${ROOT}/app/layout.tsx`;

  it("is applied by the main entry to html-rendering layouts", () => {
    const result = transform(
      "export default function RootLayout({ children }: { children: React.ReactNode }) {\n  return (\n    <html lang=\"en\">\n      <body className=\"theme\">{children}</body>\n    </html>\n  );\n}\n",
      LAYOUT_ID,
    );

    expect(result!.layoutInstrumented).toBe(true);
    expect(result!.code).toContain("nudge-ui/internal/next/mount");
    const mountExpression = "{__NudgeUiCreateElement(__NudgeUiMountElement)}";
    const mountIndex = result!.code.indexOf(mountExpression);
    expect(mountIndex).toBeGreaterThan(result!.code.indexOf("<body"));
    expect(mountIndex).toBeLessThan(result!.code.lastIndexOf("</body>"));
    expect(result!.code.indexOf(mountExpression, mountIndex + 1)).toBe(-1);
  });

  it("finds a body nested in a JSX fragment", () => {
    const result = instrumentRootLayout(
      "export default function RootLayout({ children }) {\n  return <html><><body>{children}</body></></html>;\n}\n",
    );

    const mountIndex = result!.code.indexOf("{__NudgeUiCreateElement(__NudgeUiMountElement)}");
    expect(mountIndex).toBeGreaterThan(result!.code.indexOf("<body>"));
    expect(mountIndex).toBeLessThan(result!.code.indexOf("</body>"));
  });

  it("puts the renderer capture first in an existing head", () => {
    const result = instrumentRootLayout(
      "export default function RootLayout({ children }) {\n  return <html><head><meta charSet=\"utf-8\" /></head><body>{children}</body></html>;\n}\n",
    )!;
    const head = result.code.indexOf("{__NudgeUiCreateElement(__NudgeUiHeadElement)}");
    expect(head).toBe(result.code.indexOf("<head>") + "<head>".length);
    expect(head).toBeLessThan(result.code.indexOf("<meta"));
  });

  it("adds a head when the layout has none, so the capture parses before the app's scripts", () => {
    const result = instrumentRootLayout(
      "export default function RootLayout({ children }) {\n  return <html lang=\"en\"><body>{children}</body></html>;\n}\n",
    )!;
    const head = result.code.indexOf('{__NudgeUiCreateElement("head", null, __NudgeUiCreateElement(__NudgeUiHeadElement))}');
    expect(head).toBe(result.code.indexOf('<html lang="en">') + '<html lang="en">'.length);
    expect(head).toBeLessThan(result.code.indexOf("<body>"));
  });

  it("skips layouts without a literal body element", () => {
    const source = "export default function RootLayout({ children }) {\n  return <html><Body>{children}</Body></html>;\n}\n";

    expect(instrumentRootLayout(source)).toBeNull();
  });

  it("leaves non-html layouts untouched", () => {
    const source =
      "export default function SubLayout({ children }: { children: React.ReactNode }) {\n  return <section>{children}</section>;\n}\n";
    const result = instrumentRootLayout(source);

    expect(result).toBeNull();
  });

  it("keeps a use client directive in prologue position when inserting the import", () => {
    const result = transform(
      '"use client";\nexport default function RootLayout({ children }: { children: React.ReactNode }) {\n  return <html lang=\"en\"><body>{children}</body></html>;\n}\n',
      LAYOUT_ID,
    );

    expect(result).not.toBeNull();
    const code = result!.code;
    expect(code.indexOf('"use client"')).toBeLessThan(code.indexOf("nudge-ui/internal/next/mount"));
    expect(code.trimStart().startsWith('"use client"')).toBe(true);
  });

  it("is fully idempotent across chained runs", () => {
    const source = "export default function RootLayout({ children }: { children: unknown }) {\n  return <html lang=\"en\"><body>{children}</body></html>;\n}\n";

    const first = transform(source, LAYOUT_ID)!;
    const second = transform(first.code, LAYOUT_ID);

    expect(second).toBeNull();

    expect(instrumentRootLayout(first.code)).toBeNull();
  });

  it("produces byte-identical output across repeated runs of the same input (determinism)", () => {
    const source = "export default function RootLayout({ children }: { children: unknown }) {\n  return <html lang=\"en\"><body>{children}</body></html>;\n}\n";

    const first = transform(source, LAYOUT_ID)!;
    const second = transform(source, LAYOUT_ID)!;

    expect(second.code).toBe(first.code);
  });
});

describe("directivePrologueEnd", () => {
  it("finds the insertion point after comments and directives", () => {
    expect(directivePrologueEnd('"use client";\nexport {};')).toBe('"use client";\n'.length);
    expect(
      directivePrologueEnd("// lead\n/* block */ \"use strict\";\nconst x = 1;"),
    ).toBe('// lead\n/* block */ "use strict";\n'.length);
  });

  it("returns 0 when no prologue exists", () => {
    expect(directivePrologueEnd("const x = 1;\n")).toBe(0);
  });

  it("returns source length for comment-only or empty sources", () => {
    expect(directivePrologueEnd("// only a comment")).toBe("// only a comment".length);
    expect(directivePrologueEnd("")).toBe(0);
  });
});
