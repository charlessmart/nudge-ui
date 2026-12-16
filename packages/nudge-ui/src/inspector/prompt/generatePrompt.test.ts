// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { countPromptChanges, generatePrompt } from "./generatePrompt.ts";
import { detectFramework } from "./detectFramework.ts";
import type { ElementChangeRecord, TextContentChangeRecord } from "../changes/types.ts";
import type { TokenEntry } from "../../css/model/index.ts";
import { makeComponentChange } from "../changes/_testUtils.ts";
import type { StructuralChange, StructuralUnwrap, StructuralWrap } from "../projection/structuralProjection.ts";
import { WRAPPER_CID, wrapperSource, wrapperStyleRecord } from "../changes/wrapperIdentity.ts";
import { configureNudgeUiRuntime } from "../runtime/runtimeConfig.ts";
import { DEFAULT_CUSTOM_INSTRUCTIONS } from "./promptSettings.ts";
import { PROMPT_INTRO } from "./promptDocument.ts";

const EMPTY_PROMPT = "There are no changes to export yet. Make a change in the Nudge UI inspector first.";

const SURFACE_RAISED: TokenEntry = { name: "--color-surface-raised", value: "#ffffff", source: "styles.css:1" };
const SURFACE_SUNKEN: TokenEntry = { name: "--color-surface-sunken", value: "#f5f5f5", source: "styles.css:2" };
const SPACE_3: TokenEntry = { name: "--space-3", value: "12px", source: "styles.css:3" };

function rec(
  overrides: Partial<ElementChangeRecord> & { cid: string; file: string; property: string; line?: number },
): ElementChangeRecord {
  return {
    line: 42,
    selector: `[data-cid="${overrides.cid}"][data-src*="${overrides.file}:${overrides.line ?? 42}"]`,
    oldToken: null,
    newToken: null,
    source: { file: overrides.file, line: overrides.line ?? 42, component: overrides.cid },
    ...overrides,
  };
}

/** A structural reference: an element's source site plus the rendered evidence that finds it. */
function site(cid: string, src: string, text: string | null, occurrence = 0, props: string | null = null) {
  return { sourceSite: { cid, src }, locator: { kind: "evidence" as const, occurrence, props, text } };
}

/** A literal text edit on the element authored at `src` (`file:line:column`). */
function textChange(id: string, cid: string, src: string, before: string, after: string): TextContentChangeRecord {
  const [file = "", line, column] = src.split(":");
  return {
    kind: "text-content", id,
    target: { sourceSite: { cid, src }, occurrence: 0, props: null, ariaLabel: null, beforeText: before },
    source: { file, line: Number(line), column: Number(column), component: cid },
    selector: `[data-cid="${cid}"][data-src*="${src}"]`,
    before, after, authoredAs: "literal",
  };
}

/** Mirrors the Astro host Adapter's declared runtime policy (astroRuntimeConfig.ts). */
function configureAstroHost(): void {
  configureNudgeUiRuntime({
    projectId: "prompt-fixture",
    host: "astro",
    framework: "Astro",
    stylingSystem: "CSS custom properties",
    stylingDialects: [],
    capabilities: {
      componentSemantics: true,
      sourceCoordinates: {
        exactCidPrefixes: ["astro:"],
        exactFileExtensions: [".astro", ".html", ".htm"],
      },
    },
    tokenCatalog: [],
    tokens: [],
    tokenDiagnostics: [],
    tokenGeneration: "",
    componentContracts: [],
  });
}

function configureDefaultHost(): void {
  configureNudgeUiRuntime({
    projectId: "prompt-fixture",
    host: "vite-react",
    framework: "React",
    stylingSystem: "CSS custom properties",
    stylingDialects: [],
    capabilities: { componentSemantics: true },
    tokenCatalog: [],
    tokens: [],
    tokenDiagnostics: [],
    tokenGeneration: "",
    componentContracts: [],
  });
}

afterEach(configureDefaultHost);

describe("generatePrompt", () => {
  it("appends the default custom instructions after the requested changes", () => {
    const out = generatePrompt([makeComponentChange()]);

    expect(out.endsWith(`\n\n${DEFAULT_CUSTOM_INSTRUCTIONS}`)).toBe(true);
    expect(out.indexOf(DEFAULT_CUSTOM_INSTRUCTIONS)).toBeGreaterThan(out.indexOf("Button component"));
  });

  it("appends supplied custom instructions and allows them to be cleared", () => {
    const custom = "Use the project's existing component patterns.\nKeep the implementation concise.";
    const out = generatePrompt([makeComponentChange()], undefined, [], custom);

    expect(out.endsWith(`\n\n${custom}`)).toBe(true);
    expect(out).not.toContain(DEFAULT_CUSTOM_INSTRUCTIONS);
    expect(generatePrompt([makeComponentChange()], undefined, [], "")).not.toContain(DEFAULT_CUSTOM_INSTRUCTIONS);
  });

  it("renders semantic component prop intent at the invocation callsite", () => {
    const change = makeComponentChange();
    const out = generatePrompt([change]);
    expect(out).toContain("Every Button component rendered from src/App.tsx:12:4:\n");
    expect(out).toContain('- Change the variant prop from "primary" to "secondary".\n');
    expect(out).not.toContain("replace the invocation prop literal");
    expect(out).not.toContain("Selectors (fallback)");
    expect(out).not.toContain("data-cid");
    expect(out).not.toContain("component-callsite:");
  });

  it("keeps an explicit repeated-output scope and bounded evidence in component prompts", () => {
    const out = generatePrompt([makeComponentChange({
      property: "label",
      before: { kind: "value", value: "Repeated literal" },
      after: "All outputs",
      scope: "source-site",
      evidence: {
        occurrence: 1,
        props: 'label:"Repeated literal"',
        ariaLabel: null,
        beforeText: "Repeated literal",
        mountedCount: 2,
      },
    })]);
    expect(out).toContain('Every Button component rendered from src/App.tsx:12:4 (for example, the one that says "Repeated literal"; currently 2 on the page):');
    expect(out).not.toContain("Rendered occurrence");
    expect(out).not.toContain('label:"Repeated literal"');
  });

  it.each(["rendered-instance", "source-site"] as const)("preserves %s scope in component and text requests", (scope) => {
    const component = makeComponentChange({
      property: "label", before: { kind: "value", value: "Repeated literal" }, after: "Updated label", scope,
      evidence: { occurrence: 1, props: null, ariaLabel: null, beforeText: "Repeated literal", mountedCount: 2 },
    });
    const text: TextContentChangeRecord = {
      kind: "text-content", id: "repeated-text",
      target: {
        sourceSite: { cid: "Label", src: "src/App.tsx:12:4" }, occurrence: 1,
        props: null, ariaLabel: null, beforeText: "Repeated literal",
      },
      source: { file: "src/App.tsx", line: 12, column: 4, component: "Label" },
      selector: '[data-cid="Label"]', before: "Repeated literal", after: "Updated label", authoredAs: "literal", scope,
      evidence: { callsiteId: "src/App.tsx:12:4", componentName: "Label", property: "text", mountedCount: 2 },
    };
    const opening = scope === "rendered-instance" ? "Just this" : "Every";

    expect(generatePrompt([component])).toContain(`\n${opening} Button component`);
    expect(generatePrompt([text])).toContain(`\n${opening} element`);
  });

  it("keeps primitive children authorship guidance in the semantic prompt", () => {
    const change = makeComponentChange({
      property: "children",
      before: { kind: "value", value: "Save" },
      after: "Publish",
      authoredAs: "expression",
      target: { componentName: "Badge" },
    });
    const out = generatePrompt([change]);
    expect(out).toContain("Every Badge component rendered from");
    expect(out).toContain('- Change the children prop from "Save" to "Publish" (it\'s an expression in the code, so keep it and update its logic).');
  });

  it("tells the agent to replace literal child text", () => {
    const change = makeComponentChange({
      property: "children",
      before: { kind: "value", value: "Save" },
      after: "Publish",
      authoredAs: "literal",
      target: { componentName: "Badge" },
    });
    const out = generatePrompt([change]);
    expect(out).toContain('- Change the children prop from "Save" to "Publish" (it\'s plain text in the code, so just replace it).');
    expect(out).not.toContain("replace the invocation prop literal");
  });

  it("keeps rendered text with quotes, backticks, and newlines on one line", () => {
    const change = textChange("text-escape", "Copy", "src/Copy.tsx:8:3", "before `tick`\nnext", 'after "quote" ~~~\nnext');
    const out = generatePrompt([change]);

    expect(out).toContain('- Change the text from "before `tick`\\nnext" to "after \\"quote\\" ~~~\\nnext".');
    expect(out).not.toContain("tick`\nnext");
  });

  it("renders structural intent as concise source-edit instructions", () => {
    const structural: StructuralChange[] = [
      {
        id: "delete-1",
        kind: "delete",
        target: site("RepeatedItem", "src/App.tsx:12:5", "Repeated 3", 2, '{"label":"Three"}'),
      },
      {
        id: "move-1",
        kind: "move",
        target: site("NavItem", "src/Nav.tsx:8:3", "Docs", 2),
        source: { parent: site("Navigation", "src/Nav.tsx:4:1", "Home Docs Blog") },
        destination: {
          parent: site("Navigation", "src/Nav.tsx:4:1", "Home Docs Blog"),
          before: site("NavItem", "src/Nav.tsx:8:3", "Blog", 1),
        },
        presentation: { sourceParentTag: "nav", destinationParentTag: "nav", fromIndex: 3, toIndex: 2 },
      },
    ];

    const out = generatePrompt([], undefined, structural);

    expect(out).toContain('The element in src/App.tsx:12:5 that says "Repeated 3":\n- Remove it from the source.');
    expect(out).toContain('The element in src/Nav.tsx:8:3 that says "Docs":\n- Move it before the element in src/Nav.tsx:8:3 that says "Blog", inside Navigation (src/Nav.tsx:4:1).');
    expect(out).not.toContain("rendered occurrence");
    expect(out).not.toContain("Presentation:");
    expect(out).not.toContain("data-cid");
    expect(out).not.toContain("data-projection-instance");
    expect(out).not.toContain("elementId");
  });

  it("describes a cross-container move with source and destination sites", () => {
    const structural: StructuralChange[] = [{
      id: "move-cross",
      kind: "move",
      target: site("NavItem", "src/Nav.tsx:8:3", "Docs"),
      source: { parent: site("Navigation", "src/Nav.tsx:4:1", "Home Docs") },
      destination: {
        parent: site("FooterLinks", "src/Footer.tsx:9:3", "Blog"),
        before: site("FooterItem", "src/Footer.tsx:10:5", "Blog"),
      },
      presentation: { sourceParentTag: "nav", destinationParentTag: "aside", fromIndex: 1, toIndex: 1 },
    }];

    expect(generatePrompt([], undefined, structural)).toContain(
      '- Move it from Navigation (src/Nav.tsx:4:1) into FooterLinks (src/Footer.tsx:9:3), before the element in src/Footer.tsx:10:5 that says "Blog".',
    );
  });

  it("describes a move into a component's children at its invocation, not its definition", () => {
    const structural: StructuralChange[] = [{
      id: "move-into-stack",
      kind: "move",
      target: site("Page", "src/Page.tsx:30:5", "Note"),
      source: { parent: site("Page", "src/Page.tsx:28:3", "Note") },
      destination: {
        parent: site("Stack", "src/ui/Stack.tsx:8:10", "Title", 1),
        before: null,
        childrenOf: { callsiteId: "src/Page.tsx:12:5", componentName: "Stack" },
      },
      presentation: { sourceParentTag: "section", destinationParentTag: "div", fromIndex: 2, toIndex: 1 },
    }];

    expect(generatePrompt([], undefined, structural)).toContain(
      "- Move it from Page (src/Page.tsx:28:3) into the children of the <Stack> at src/Page.tsx:12:5, at the end.",
    );
  });

  it("exports only the final destination for each moved element", () => {
    const target = site("App", "src/App.tsx:157:14", "Column two");
    const parent = site("App", "src/App.tsx:150:12", "Grid", 0, "className:grid");
    const structural: StructuralChange[] = [
      {
        id: "move-1",
        kind: "move",
        target,
        source: { parent },
        destination: {
          parent,
          before: site("App", "src/App.tsx:156:14", null, 0, "className:divider"),
        },
        presentation: { sourceParentTag: "div", destinationParentTag: "div", fromIndex: 2, toIndex: 1 },
      },
      {
        id: "move-2",
        kind: "move",
        target,
        source: { parent },
        destination: {
          parent,
          before: site("App", "src/App.tsx:162:14", null, 0, "className:divider"),
        },
        presentation: { sourceParentTag: "div", destinationParentTag: "div", fromIndex: 1, toIndex: 3 },
      },
      {
        id: "move-3",
        kind: "move",
        target,
        source: { parent },
        destination: {
          parent,
          before: site("App", "src/App.tsx:151:14", "Column one", 0, "className:column"),
        },
        presentation: { sourceParentTag: "div", destinationParentTag: "div", fromIndex: 3, toIndex: 0 },
      },
    ];

    const out = generatePrompt([], undefined, structural);

    expect(out.split("\n").filter((line) => line.startsWith("- Move it "))).toHaveLength(1);
    expect(out).toContain('The element in src/App.tsx:157:14 that says "Column two":');
    expect(countPromptChanges([], structural)).toBe(1);
    expect(structural).toHaveLength(3);
    expect(out).toContain('before the element in src/App.tsx:151:14 that says "Column one"');
    expect(out).not.toContain("src/App.tsx:156:14");
    expect(out).not.toContain("src/App.tsx:162:14");
    expect(out).not.toContain("data-cid");
  });

  it("omits a single-target move sequence that returns to its starting position", () => {
    const target = site("App", "src/App.tsx:153:16", "Heading");
    const parent = site("App", "src/App.tsx:151:14", "Column", 0, "className:column");
    const structural: StructuralChange[] = [
      {
        id: "move-heading-to-end",
        kind: "move",
        target,
        source: { parent },
        destination: { parent, before: null },
        presentation: { sourceParentTag: "article", destinationParentTag: "article", fromIndex: 1, toIndex: 2 },
      },
      {
        id: "move-heading-home",
        kind: "move",
        target,
        source: { parent },
        destination: {
          parent,
          before: site("App", "src/App.tsx:154:16", "Body"),
        },
        presentation: { sourceParentTag: "article", destinationParentTag: "article", fromIndex: 2, toIndex: 1 },
      },
    ];

    const out = generatePrompt([rec({
      cid: "App",
      file: "src/App.tsx",
      line: 153,
      property: "font-weight",
      oldRawValue: "600",
      rawValue: "700",
    })], undefined, structural);

    expect(out).not.toContain("src/App.tsx:153:16");
    expect(out).toContain("- Change font-weight from 600 to 700.");
    expect(out).not.toContain("Move it");
    expect(generatePrompt([], undefined, structural)).toBe(EMPTY_PROMPT);
  });

  it("omits a cross-container sequence only when it returns to the initial parent position", () => {
    const target = site("Item", "src/App.tsx:20:5", "Docs");
    const source = site("Navigation", "src/Nav.tsx:4:1", "Home Docs");
    const middle = site("FooterLinks", "src/Footer.tsx:9:3", "Blog");
    const structural: StructuralChange[] = [
      {
        id: "move-out",
        kind: "move",
        target,
        source: { parent: source },
        destination: { parent: middle, before: null },
        presentation: { sourceParentTag: "nav", destinationParentTag: "aside", fromIndex: 1, toIndex: 0 },
      },
      {
        id: "move-home",
        kind: "move",
        target,
        source: { parent: middle },
        destination: {
          parent: {
            ...source,
            locator: { ...source.locator, text: "Home" },
          },
          before: site("NavItem", "src/Nav.tsx:8:3", "Docs"),
        },
        presentation: { sourceParentTag: "aside", destinationParentTag: "nav", fromIndex: 0, toIndex: 1 },
      },
    ];

    expect(generatePrompt([], undefined, structural)).toBe(EMPTY_PROMPT);
  });

  it("keeps authored columns for JSX sources under hosts that declare no policy", () => {
    // Vite and Next capture data-src before React's transform, so JSX columns stay exact.
    const out = generatePrompt([rec({
      cid: "Counter",
      file: "src/components/Counter.tsx",
      line: 14,
      column: 9,
      property: "color",
      rawValue: "blue",
      selector: '[data-cid="Counter"][data-src="src/components/Counter.tsx:14:9"]',
    })]);

    expect(out).toContain("in src/components/Counter.tsx:14:9");
  });

  it("uses exact source coordinates for static HTML changes", () => {
    const change = rec({
      cid: "html:button",
      file: "index.html",
      line: 3,
      column: 17,
      property: "color",
      rawValue: "blue",
      selector: '[data-cid="html:button"][data-src="index.html:3:17"]',
    });

    const out = generatePrompt([change], {
      framework: "HTML",
      stylingSystem: "CSS custom properties",
    });

    expect(out).not.toContain("Framework:");
    expect(out).toContain("in index.html:3:17");
    expect(out).not.toContain("data-cid");
  });

  it("keys exact source coordinates off each element's identity origin, not the document framework", () => {
    configureAstroHost();
    const change = rec({
      cid: "astro:H1",
      file: "src/pages/about.astro",
      line: 12,
      column: 7,
      property: "color",
      rawValue: "blue",
      selector: '[data-cid="astro:H1"][data-src="src/pages/about.astro:12:7"]',
    });

    const out = generatePrompt([change], {
      framework: "Astro",
      stylingSystem: "CSS custom properties",
    });

    expect(out).toContain("in src/pages/about.astro:12:7");
    expect(out).not.toContain("data-cid");

    // The host-declared policy decides precision, not the document's framework hint.
    const otherFrameworkOut = generatePrompt([change], {
      framework: "React",
      stylingSystem: "CSS custom properties",
    });
    expect(otherFrameworkOut).toContain("in src/pages/about.astro:12:7");
  });

  it("renders React island JSX elements at line precision inside an Astro document", () => {
    configureAstroHost();
    // Astro island internals are line-precision origins; the document hint must not upgrade them.
    const out = generatePrompt([rec({
      cid: "Counter",
      file: "src/components/Counter.tsx",
      line: 14,
      column: 9,
      property: "color",
      rawValue: "blue",
      selector: '[data-cid="Counter"][data-src="src/components/Counter.tsx:14:9"]',
    })], {
      framework: "Astro",
      stylingSystem: "CSS custom properties",
    });

    expect(out).toContain("in src/components/Counter.tsx:14");
    expect(out).not.toMatch(/Counter\.tsx:14:\d/);
    expect(out).not.toContain("data-cid");
  });

  it("keeps exact coordinates for author-supplied cids on authored static sources", () => {
    configureAstroHost();
    // Precision follows the source file, not the cid: author-written cids keep exact data-src.
    const out = generatePrompt([rec({
      cid: "Hero",
      file: "src/pages/index.astro",
      line: 8,
      column: 3,
      property: "color",
      rawValue: "blue",
      selector: '[data-cid="Hero"][data-src="src/pages/index.astro:8:3"]',
    })], { framework: "Astro", stylingSystem: "CSS custom properties" });

    expect(out).toContain("in src/pages/index.astro:8:3");
  });

  it("renders text changes on JSX elements at line precision inside an Astro document", () => {
    configureAstroHost();
    const change = textChange("text-astro-island", "Counter", "src/components/Counter.tsx:14:9", "Count", "Counter");
    const out = generatePrompt([change], {
      framework: "Astro",
      stylingSystem: "CSS custom properties",
    });

    expect(out).toContain("in src/components/Counter.tsx:14");
    expect(out).not.toMatch(/Counter\.tsx:14:\d/);
  });

  it("identifies unannotated Astro elements by rendered content without fabricating source", () => {
    configureAstroHost();
    // Degraded Astro identity: no annotations, so the prompt must not invent `file:0` or expose selectors.
    const out = generatePrompt([rec({
      cid: "astro:H1",
      file: "",
      line: 0,
      column: 0,
      property: "color",
      rawValue: "blue",
      selector: '[data-cid="astro:H1"]',
      source: { file: "", line: 0, component: "astro:H1" },
      runtimeEvidence: {
        reason: "unannotated",
        tagName: "h1",
        text: "About the studio",
        props: null,
        ariaLabel: null,
      },
    })], { framework: "Astro", stylingSystem: "CSS custom properties" });

    expect(out).toContain('The h1 heading that says "About the studio":\n');
    expect(out).not.toContain("source unknown");
    expect(out).not.toContain("astro:H1");
    expect(out).not.toContain("(:0");
    expect(out).not.toContain("data-cid");
  });

  it("describes runtime-created HTML by its two best rendered clues", () => {
    const out = generatePrompt([rec({
      cid: "nudge-ui-runtime-1",
      file: "",
      line: 0,
      column: 0,
      property: "color",
      rawValue: "red",
      selector: '[data-cid="nudge-ui-runtime-1"][data-src="nudge-ui:unknown:1"]',
      source: { file: "", line: 0, component: "nudge-ui-runtime-1" },
      runtimeEvidence: {
        tagName: "button",
        domPath: "main > button.save",
        text: "Save",
        props: null,
        ariaLabel: "Save action",
      },
    })], { framework: "HTML", stylingSystem: "CSS custom properties" });

    expect(out).toContain('The button that says "Save" labeled "Save action":\n- Set color to red.');
    expect(out).not.toContain("main > button.save");
    expect(out).not.toContain("nudge-ui-runtime-");
    expect(out).not.toContain("nudge-ui:unknown:");
    expect(out).not.toContain("Source: unknown");
    expect(out).not.toContain("source unknown");
    expect(out).not.toContain("runtime-created DOM");
    expect(out).not.toContain(" · base");
    expect(out).not.toContain("data-cid");
    expect(out).not.toContain("(:0");
  });

  it("asks a React Native project for styles rather than CSS", () => {
    const change = rec({ cid: "RideCard", file: "components/RideCard.tsx", line: 12, property: "padding-top", rawValue: "12px" });
    const native = generatePrompt([change], { framework: "React Native", stylingSystem: "CSS custom properties" }, [], "", []);
    const web = generatePrompt([change], { framework: "React", stylingSystem: "CSS custom properties" }, [], "", []);

    expect(native).toContain("write them as React Native styles");
    expect(native).toContain("`paddingTop: 12`");
    expect(web).not.toContain("React Native");
  });

  it("says where an inline style value lives in source", () => {
    const literal = generatePrompt([rec({
      cid: "Row", file: "Row.tsx", property: "padding-left", rawValue: "8px", oldRawValue: "4px",
      inlineSource: { kind: "literal", property: "paddingHorizontal", source: "4" },
    })]);
    const expression = generatePrompt([rec({
      cid: "Row", file: "Row.tsx", property: "color", rawValue: "red",
      inlineSource: { kind: "expression", property: "color", source: "colors.text" },
    })]);
    const opaque = generatePrompt([rec({
      cid: "Row", file: "Row.tsx", property: "width", rawValue: "40px",
      inlineSource: { kind: "opaque", source: "sizeStyle" },
    })]);

    expect(literal).toContain("written on the element's style prop as `paddingHorizontal: 4`; change it there.");
    expect(expression).toContain("`color: colors.text`. Decide whether to change what `colors.text` holds");
    expect(opaque).toContain("through `sizeStyle`. Trace where it is set before changing it.");
  });

  it("preserves hover intent for legacy runtime edits without element evidence", () => {
    const out = generatePrompt([rec({
      cid: "nudge-ui-runtime-9", file: "nudge-ui:unknown:9", line: 0,
      property: "opacity", rawValue: "0.5", state: "hover",
    })]);

    expect(out).toContain("The element:\n- On hover, set opacity to 0.5.");
    expect(out).not.toContain("nudge-ui-runtime-");
    expect(out).not.toContain("nudge-ui:unknown:");
  });

  it("keeps runtime text, removals, and comments readable without generated identities", () => {
    const sourceSite = { cid: "nudge-ui-runtime-7", src: "nudge-ui:unknown:7" };
    const target = {
      sourceSite,
      locator: { kind: "evidence" as const, occurrence: 0, props: null, text: "Save", ariaLabel: "Save action" },
    };
    const change: TextContentChangeRecord = {
      kind: "text-content",
      id: "text-runtime",
      target: { sourceSite, occurrence: 0, props: null, ariaLabel: "Save action", beforeText: "Save" },
      source: { file: sourceSite.src, line: 0, column: 0, component: sourceSite.cid },
      selector: '[data-cid="nudge-ui-runtime-7"]',
      before: "Save",
      after: "Publish",
      authoredAs: "unknown",
    };
    const out = generatePrompt([change], undefined, [{ id: "remove-runtime", kind: "delete", target }], "", [{
      id: "comment-runtime", route: "https://example.com/", target, tag: "button", note: "Make this easier to find",
      baseline: "", viewport: "", handedOff: false,
    }]);

    expect(out).toContain('- Change the text from "Save" to "Publish".');
    expect(out).toContain("- Remove it from the source.");
    expect(out).toContain("Make this easier to find");
    expect(out).toContain("Save action");
    expect(out).not.toContain("nudge-ui-runtime-");
    expect(out).not.toContain("nudge-ui:unknown:");
    expect(out).not.toContain("source unknown");
    expect(out).not.toContain("runtime-created DOM");
  });

  it("bounds and flattens arbitrary runtime evidence values", () => {
    const props = "props `with` backticks\n~~~\n" + "p".repeat(140);
    const ariaLabel = "accessible `name`\n" + "a".repeat(140);
    const out = generatePrompt([rec({
      cid: "nudge-ui-runtime-2",
      file: "",
      line: 0,
      column: 0,
      property: "color",
      rawValue: "red",
      selector: '[data-cid="nudge-ui-runtime-2"][data-src="nudge-ui:unknown:2"]',
      source: { file: "", line: 0, component: "nudge-ui-runtime-2" },
      runtimeEvidence: {
        tagName: "CUSTOM-ELEMENT",
        text: null,
        props,
        ariaLabel,
      },
    })], { framework: "HTML", stylingSystem: "CSS custom properties" });

    const flat = (value: string) => value.replace(/\s+/g, " ").trim();
    expect(out).toContain(`The custom-element element labeled ${JSON.stringify(flat(ariaLabel.slice(0, 120)))} with the props ${flat(props.slice(0, 120))}:\n`);
    expect(out).not.toContain(flat(props.slice(0, 121)));
    expect(out).not.toContain(flat(ariaLabel.slice(0, 121)));
  });

  it("uses exact structural source coordinates for static HTML", () => {
    const structural: StructuralChange[] = [{
      id: "delete-html",
      kind: "delete",
      target: site("html:item", "index.html:12:5", "Item"),
    }];

    const out = generatePrompt(
      [],
      { framework: "HTML", stylingSystem: "CSS custom properties" },
      structural,
    );

    expect(out).toContain('The element in index.html:12:5 that says "Item":\n- Remove it from the source.');
    expect(out).not.toContain("data-cid");
  });

  it("returns the empty sentinel when there are no changes", () => {
    const out = generatePrompt([]);
    expect(out).toBe(EMPTY_PROMPT);
  });

  it("shows only the two best clues for an authored element without losing source precision", () => {
    configureAstroHost();
    const out = generatePrompt([rec({
      cid: "astro:H1", file: "src/pages/about.astro", line: 12, column: 7, property: "font-weight", rawValue: "400",
      sourceEvidence: { tagName: "h1", props: null, text: "  About\n  the studio  ", ariaLabel: "Studio heading", domPath: "main > h1.title" },
    })]);

    expect(out).toContain('The h1 heading in src/pages/about.astro:12:7 that says "About the studio":\n- Set font-weight to 400.');
    expect(out).not.toContain("Studio heading");
    expect(out).not.toContain("main > h1.title");
    expect(out).not.toContain("Every ");
    expect(out).not.toContain("data-cid");
  });

  it("uses the type and source from older npm records without inventing rendered text", () => {
    const out = generatePrompt([rec({
      cid: "Hero", file: "src/Hero.tsx", line: 8, column: 3, property: "color", rawValue: "red",
      sourceEvidence: { tagName: "p", props: null },
    })]);

    expect(out).toContain("The paragraph in src/Hero.tsx:8:3:\n- Set color to red.");
    expect(out).not.toContain("that says");
    expect(out).not.toContain("located at");
  });

  it("groups a runtime heading's style, copy, and note together before the paragraph", () => {
    const sourceSite = { cid: "nudge-ui-runtime-4", src: "nudge-ui:unknown:4" };
    const headingStyle = rec({
      cid: sourceSite.cid, file: "", line: 0, property: "font-weight", oldRawValue: "600", rawValue: "400",
      runtimeEvidence: { tagName: "h1", text: "Original title", domPath: "main > header > h1", props: null, ariaLabel: null },
    });
    const paragraphStyle = rec({
      cid: "nudge-ui-runtime-5", file: "", line: 0, property: "font-size", rawValue: "32px",
      runtimeEvidence: { tagName: "p", text: "Intro copy", domPath: "main > header > p", props: null, ariaLabel: null },
    });
    const copy: TextContentChangeRecord = {
      kind: "text-content", id: "heading-copy", target: { sourceSite, occurrence: 0, props: null, ariaLabel: null, beforeText: "Original title" },
      source: { file: "", line: 0, column: 0, component: sourceSite.cid }, selector: headingStyle.selector,
      before: "Original title", after: "New title", authoredAs: "unknown",
    };
    const out = generatePrompt([headingStyle, paragraphStyle, copy], undefined, [], "", [{
      id: "heading-note", route: "https://example.com/", tag: "h1", note: "Keep this on one line",
      target: { sourceSite, locator: { kind: "evidence", occurrence: 0, props: null, text: "New title" } },
      baseline: "", viewport: "", handedOff: false,
    }]);
    const headingBlock = out.slice(out.indexOf("The h1 heading"), out.indexOf("The paragraph"));

    expect(headingBlock).toContain('The h1 heading that says "Original title" located at main > header > h1:');
    expect(headingBlock).toContain("- Change font-weight from 600 to 400.");
    expect(headingBlock).toContain('- Change the text from "Original title" to "New title".');
    expect(headingBlock).toContain('- My note on it (page: https://example.com/): "Keep this on one line"');
    expect(out.match(/^The h1 heading/gm)).toHaveLength(1);
    expect(out).toContain('The paragraph that says "Intro copy" located at main > header > p:');
    expect(out).not.toContain("nudge-ui-runtime-");
  });

  it("groups npm instance edits and notes without mixing siblings or shared-source edits", () => {
    const sourceSite = { cid: "Button", src: "src/Buttons.tsx:12:5" };
    const first = { sourceSite, locator: { kind: "evidence" as const, occurrence: 0, props: null, text: "First", ariaLabel: null } };
    const second = { sourceSite, locator: { ...first.locator, occurrence: 1, text: "Second" } };
    const firstStyle = rec({
      cid: "Button", file: "src/Buttons.tsx", line: 12, column: 5,
      property: "color", rawValue: "red", scope: "rendered-instance", instanceOverride: { id: "first", target: first },
    });
    const secondStyle = { ...firstStyle, rawValue: "blue", instanceOverride: { id: "second", target: second } };
    const sharedStyle = { ...firstStyle, property: "padding", rawValue: "16px", scope: "source-site" as const, instanceOverride: undefined };
    const copy: TextContentChangeRecord = {
      kind: "text-content", id: "first-copy",
      target: { sourceSite, occurrence: 0, props: null, ariaLabel: null, beforeText: "First" },
      source: { file: "src/Buttons.tsx", line: 12, column: 5, component: "Button" }, selector: firstStyle.selector,
      before: "First", after: "Publish", authoredAs: "expression", scope: "rendered-instance",
    };
    const out = generatePrompt([firstStyle, secondStyle, sharedStyle, copy], undefined, [], "", [{
      id: "first-note", route: "https://example.com/", tag: "button", note: "Primary action",
      target: { ...first, locator: { ...first.locator, text: "Publish" } }, baseline: "", viewport: "", handedOff: false,
    }]);
    const blocks = out.split("\n\n").slice(1);
    const firstBlock = blocks.find((block) => block.includes("Set color to red."))!;
    const secondBlock = blocks.find((block) => block.includes("Set color to blue."))!;
    const sharedBlock = blocks.find((block) => block.includes("Set padding to 16px."))!;

    expect(blocks).toHaveLength(3);
    expect(firstBlock.match(/src\/Buttons\.tsx:12:5/g)).toHaveLength(1);
    expect(firstBlock).toContain("Just this button");
    expect(firstBlock).toContain('- Change the text from "First" to "Publish".');
    expect(firstBlock).toContain('"Primary action"');
    expect(firstBlock).not.toContain("Set color to blue.");
    expect(secondBlock).toContain('that says "Second"');
    expect(secondBlock).not.toContain("Every ");
    expect(secondBlock).not.toContain("Publish");
    expect(sharedBlock).toContain("Every ");
    expect(sharedBlock).not.toContain("Just this");
    expect(sharedBlock).not.toContain("Publish");
  });

  it("groups component options for one invocation under one section", () => {
    const variant = makeComponentChange();
    const children = makeComponentChange({ property: "children", before: { kind: "value", value: "Save" }, after: "Publish" });
    const out = generatePrompt([variant, children]);

    expect(out.match(/^Every Button component/gm)).toHaveLength(1);
    expect(out).toContain('- Change the variant prop from "primary" to "secondary".');
    expect(out).toContain('- Change the children prop from "Save" to "Publish"');
  });

  it("keeps base and hover requests explicit inside one element section", () => {
    const base = rec({ cid: "Title", file: "src/Title.tsx", property: "color", rawValue: "red" });
    const hover = { ...base, state: "hover" as const, rawValue: "blue" };
    const out = generatePrompt([base, hover]);

    expect(out.match(/^The element in src\/Title\.tsx:42:$/gm)).toHaveLength(1);
    expect(out).toContain("- Set color to red.");
    expect(out).toContain("- On hover, set color to blue.");
  });

  it("renders a token swap without runtime selectors", () => {
    const r = rec({
      cid: "Button",
      file: "src/Button.tsx",
      property: "background",
      oldToken: SURFACE_RAISED,
      newToken: SURFACE_SUNKEN,
    });
    const out = generatePrompt([r]);
    expect(out.startsWith(PROMPT_INTRO)).toBe(true);
    expect(out).not.toContain("Framework:");
    expect(out).toContain("in src/Button.tsx:42");
    expect(out).toContain("- Change background from the --color-surface-raised token to the --color-surface-sunken token.");
    expect(out).not.toContain("Selectors (fallback)");
    expect(out).not.toContain("data-cid");
  });

  it("renders a raw value edit without token advice", () => {
    const r = rec({
      cid: "Button",
      file: "src/Button.tsx",
      property: "padding",
      rawValue: "16px",
      oldRawValue: "4px",
    });
    const out = generatePrompt([r]);
    expect(out).toContain("- Change padding from 4px to 16px.");
    expect(out).not.toContain("consider adding");
  });

  it("describes token swaps with the exact value the projection writes", () => {
    // Tailwind-v3-style token with a literal cssValue: the prompt must print `0.75rem`, not invalid var(theme.spacing.3).
    const tw3: TokenEntry = { ...SPACE_3, cssValue: "0.75rem" };
    const outV3 = generatePrompt([rec({
      cid: "Button",
      file: "src/Button.tsx",
      property: "padding",
      newToken: tw3,
    })]);
    expect(outV3).toContain("- Set padding to 0.75rem.");

    const ve: TokenEntry = {
      name: "theme.color.accent",
      value: "#123456",
      source: "theme.css.ts:1",
      cssName: "--color-accent__hash",
    };
    const outVe = generatePrompt([rec({
      cid: "Button",
      file: "src/Button.tsx",
      property: "color",
      newToken: ve,
    })]);
    expect(outVe).toContain("- Set color to var(--color-accent__hash).");
    expect(outVe).not.toContain("var(theme.color.accent)");
  });

  it("preserves logical source intent when the preview edit is physical", () => {
    const out = generatePrompt([rec({
      cid: "Card",
      file: "src/Card.tsx",
      property: "padding-left",
      oldRawValue: "16px",
      rawValue: "24px",
      sourceProperty: "padding-inline",
      sourceAuthoredValue: "var(--space-4)",
    })]);
    expect(out).toContain("logical properties");
    expect(out).toContain("- Change padding-left from 16px to 24px.\n  In the code this is written as padding-inline: var(--space-4). I previewed it using padding-left.");
  });

  it("renders a raw value edit with only the new value when no old value is recorded", () => {
    const r = rec({
      cid: "Button",
      file: "src/Button.tsx",
      property: "padding",
      rawValue: "16px",
    });
    const out = generatePrompt([r]);
    expect(out).toContain("- Set padding to 16px.");
    expect(out).not.toContain("Change padding from");
  });

  it("renders a promotion of a hardcoded value to a token", () => {
    const r = rec({
      cid: "Button",
      file: "src/Button.tsx",
      property: "border-radius",
      newToken: SPACE_3,
      oldRawValue: "8px",
    });
    const out = generatePrompt([r]);
    expect(out).toContain("- Change border-radius from 8px to var(--space-3).");
  });

  it("groups multiple changes for the same element + file under one heading", () => {
    const a = rec({
      cid: "Button",
      file: "src/Button.tsx",
      property: "background",
      oldToken: SURFACE_RAISED,
      newToken: SURFACE_SUNKEN,
    });
    const b = rec({
      cid: "Button",
      file: "src/Button.tsx",
      property: "border-radius",
      rawValue: "12px",
    });
    const out = generatePrompt([a, b]);
    const headings = out.split("\n").filter((l) => l.startsWith("The element in src/Button.tsx:42"));
    expect(headings).toHaveLength(1);
    expect(out).toContain("- Change background from the --color-surface-raised token to the --color-surface-sunken token.");
    expect(out).toContain("- Set border-radius to 12px.");
    expect(out).not.toContain("data-cid");
  });

  it("keeps CSS overrides for separate rendered instances in separate prompt groups", () => {
    const first = rec({
      cid: "RepeatedItem",
      file: "src/App.tsx",
      property: "color",
      rawValue: "red",
      scope: "rendered-instance",
      instanceOverride: {
        id: "override-first",
        target: {
          sourceSite: { cid: "RepeatedItem", src: "src/App.tsx:12:5" },
          locator: { kind: "evidence", occurrence: 0, props: null, text: "First", ariaLabel: null },
        },
      },
    });
    const second = rec({
      cid: "RepeatedItem",
      file: "src/App.tsx",
      property: "color",
      rawValue: "blue",
      scope: "rendered-instance",
      instanceOverride: {
        id: "override-second",
        target: {
          sourceSite: { cid: "RepeatedItem", src: "src/App.tsx:12:5" },
          locator: { kind: "evidence", occurrence: 1, props: null, text: "Second", ariaLabel: null },
        },
      },
    });

    const out = generatePrompt([first, second]);
    expect(out).toContain('that says "First"');
    expect(out).toContain('that says "Second"');
    expect(out.split("\n").filter((line) => line.startsWith("Just this element"))).toHaveLength(2);
  });

  it("renders multiple headings for changes across multiple elements", () => {
    const a = rec({
      cid: "Button",
      file: "src/Button.tsx",
      property: "background",
      oldToken: SURFACE_RAISED,
      newToken: SURFACE_SUNKEN,
    });
    const b = rec({
      cid: "NavLink",
      file: "src/components/Header.tsx",
      line: 58,
      property: "color",
      oldToken: null,
      newToken: SURFACE_RAISED,
    });
    const out = generatePrompt([a, b]);
    expect(out).toContain("in src/Button.tsx:42");
    expect(out).toContain("in src/components/Header.tsx:58");
    expect(out).not.toContain("data-cid");
  });



  it("deduplicates by diffing first vs last, ignoring intermediate changes", () => {
    const a = rec({
      cid: "Button",
      file: "src/Button.tsx",
      property: "padding",
      rawValue: "8px",
      oldRawValue: "4px",
    });
    const b = rec({
      cid: "Button",
      file: "src/Button.tsx",
      property: "padding",
      rawValue: "12px",
      oldRawValue: "8px",
    });
    const c = rec({
      cid: "Button",
      file: "src/Button.tsx",
      property: "padding",
      rawValue: "16px",
      oldRawValue: "12px",
    });
    const out = generatePrompt([a, b, c]);
    expect(out).toContain("- Change padding from 4px to 16px.");
    expect(out).not.toContain("8px to 12px");
  });

  it("deduplicates token swaps by diffing original token vs final token", () => {
    const a = rec({
      cid: "Button",
      file: "src/Button.tsx",
      property: "background",
      oldToken: SURFACE_RAISED,
      newToken: SURFACE_SUNKEN,
    });
    const b = rec({
      cid: "Button",
      file: "src/Button.tsx",
      property: "background",
      oldToken: SURFACE_SUNKEN,
      newToken: SPACE_3,
    });
    const out = generatePrompt([a, b]);
    expect(out).toContain(
      "- Change background from the --color-surface-raised token to the --space-3 token.",
    );
    expect(out).not.toContain("--color-surface-sunken token to");
  });

  it("deduplication is scoped per element — different cid properties are not collapsed", () => {
    const a = rec({
      cid: "Button",
      file: "src/Button.tsx",
      property: "padding",
      rawValue: "8px",
    });
    const b = rec({
      cid: "NavLink",
      file: "src/components/Header.tsx",
      property: "padding",
      rawValue: "16px",
    });
    const out = generatePrompt([a, b]);
    expect(out).toContain("in src/Button.tsx:42");
    expect(out).toContain("in src/components/Header.tsx:42");
    expect(out).toContain("Set padding to 8px.");
    expect(out).toContain("Set padding to 16px.");
  });

  it("does not surface framework hints in the prompt", () => {
    const r = rec({
      cid: "Button",
      file: "src/Button.tsx",
      property: "background",
      oldToken: SURFACE_RAISED,
      newToken: SURFACE_SUNKEN,
    });
    const out = generatePrompt([r], { framework: "React", stylingSystem: "vanilla-extract (sprinkles)" });
    expect(out).not.toContain("Framework:");
  });

  it("uses human-readable adapter token names", () => {
    const out = generatePrompt([rec({
      cid: "SprinklesCard",
      file: "src/Card.tsx",
      property: "color",
      oldToken: { name: "theme.color.brand", cssName: "--color-brand__hash", value: "#123456", source: "theme.ts", adapter: "vanilla-extract" },
      newToken: { name: "theme.color.accent", cssName: "--color-accent__hash", value: "#abcdef", source: "theme.ts", adapter: "vanilla-extract" },
    })], { framework: "React", stylingSystem: "vanilla-extract (sprinkles)" });
    expect(out).toContain("theme.color.brand");
    expect(out).toContain("theme.color.accent");
    expect(out).not.toContain("--color-accent__hash");
  });

  it("names the Tailwind utility a token edit corresponds to", () => {
    const out = generatePrompt([rec({
      cid: "Button",
      file: "src/Button.tsx",
      property: "background-color",
      oldToken: { name: "--color-surface", cssName: "--color-surface", value: "#fff", source: "app.css", adapter: "tailwind-v4" },
      newToken: { name: "--color-sunken", cssName: "--color-sunken", value: "#eee", source: "app.css", adapter: "tailwind-v4" },
    })]);
    expect(out).toContain("  In Tailwind v4 this is the bg-sunken utility, in place of bg-surface.");
  });

  it("names a Tailwind v3 theme token's utility for the edited property", () => {
    const out = generatePrompt([rec({
      cid: "Card",
      file: "src/Card.tsx",
      property: "padding",
      oldToken: null,
      newToken: { name: "theme.spacing.4", value: "1rem", cssValue: "1rem", source: "tailwind.config.js", adapter: "tailwind-v3" },
    })]);
    expect(out).toContain("  In Tailwind v3 this is the p-4 utility.");
  });

  it("renders global token edits separately with source and context", () => {
    const out = generatePrompt([{
      kind: "token",
      tokenName: "--color-text",
      file: "src/theme.css",
      line: 6,
      selector: ':root[data-theme="dark"]',
      property: "--color-text",
      rawValue: "var(--color-neutral-100)",
      oldRawValue: "#eeeeee",
      important: false,
      context: {},
      contextLabel: 'root[data-theme="dark"]',
      source: { file: "src/theme.css", line: 6, component: "Global token" },
    }]);
    expect(out).toContain("Site-wide design tokens:");
    expect(out).toContain('- Change --color-text from #eeeeee to var(--color-neutral-100) (in root[data-theme="dark"], src/theme.css:6).');
    expect(out).not.toContain("Selectors (fallback)");
  });

  it("reads as plain text in the user's voice, with no Markdown", () => {
    const sourceSite = { cid: "Item", src: "src/App.tsx:12:5" };
    const text: TextContentChangeRecord = {
      kind: "text-content", id: "plain-text",
      target: { sourceSite, occurrence: 0, props: null, ariaLabel: null, beforeText: "Save", tagName: "button" },
      source: { file: "src/App.tsx", line: 12, column: 5, component: "Item" }, selector: '[data-cid="Item"]',
      before: "Save", after: "Publish", authoredAs: "literal",
    };
    const structural: StructuralChange[] = [{
      id: "plain-delete", kind: "delete",
      target: { sourceSite: { cid: "Row", src: "src/App.tsx:30:5" }, locator: { kind: "evidence", occurrence: 1, props: null, text: "Extra row" } },
    }];
    const out = generatePrompt([
      rec({ cid: "Button", file: "src/Button.tsx", property: "background", oldToken: SURFACE_RAISED, newToken: SURFACE_SUNKEN }),
      rec({ cid: "Button", file: "src/Button.tsx", property: "color", oldRawValue: "red", rawValue: "blue", state: "hover" }),
      makeComponentChange(),
      text,
      { kind: "token", tokenName: "--color-text", file: "src/theme.css", line: 6, selector: ":root", property: "--color-text",
        rawValue: "#111111", oldRawValue: "#eeeeee", important: false, context: {}, contextLabel: ":root",
        source: { file: "src/theme.css", line: 6, component: "Global token" } },
    ], undefined, structural, DEFAULT_CUSTOM_INSTRUCTIONS, [{
      id: "plain-note", route: "https://example.com/", tag: "button", note: "Make this easier to find",
      target: { sourceSite, locator: { kind: "evidence", occurrence: 0, props: null, text: "Publish", ariaLabel: null } },
      baseline: "", viewport: "", handedOff: false,
    }]);

    expect(out.startsWith(`${PROMPT_INTRO}\n\n`)).toBe(true);
    expect(out.endsWith(`\n\n${DEFAULT_CUSTOM_INSTRUCTIONS}`)).toBe(true);
    expect(out).not.toMatch(/^#{1,6} /m);
    expect(out).not.toContain("**");
    expect(out).not.toContain("`");
    expect(out).not.toContain("~~~");
    expect(out).not.toContain("<!--");
  });

  describe("element clues", () => {
    const evidence = {
      tagName: "button", props: 'variant="primary"', text: "Get started", ariaLabel: "Start now",
      domPath: "main > button.cta", elementId: "cta",
    };
    const runtimeRec = (runtimeEvidence: NonNullable<ElementChangeRecord["runtimeEvidence"]>) => rec({
      cid: "nudge-ui-runtime-3", file: "", line: 0, column: 0, property: "color", rawValue: "red",
      source: { file: "", line: 0, component: "nudge-ui-runtime-3" }, runtimeEvidence,
    });

    it("points at an authored element with its source location and element ID", () => {
      const out = generatePrompt([rec({
        cid: "Button", file: "src/Hero.tsx", line: 14, column: 6, property: "color", rawValue: "red", sourceEvidence: evidence,
      })]);

      expect(out).toContain('The button in src/Hero.tsx:14:6 with the id "cta":\n');
      for (const dropped of ["Get started", "Start now", "variant", "main > button.cta"]) expect(out).not.toContain(dropped);
    });

    it("falls back to the next best clue when an authored element has no ID", () => {
      const out = generatePrompt([rec({
        cid: "Button", file: "src/Hero.tsx", line: 14, column: 6, property: "color", rawValue: "red",
        sourceEvidence: { ...evidence, elementId: null },
      })]);

      expect(out).toContain('The button in src/Hero.tsx:14:6 that says "Get started":\n');
      for (const dropped of ["cta", "Start now", "variant"]) expect(out).not.toContain(dropped);
    });

    it("uses the element ID and text for runtime-created elements, then labels, props, and DOM paths", () => {
      expect(generatePrompt([runtimeRec(evidence)])).toContain('The button with the id "cta" that says "Get started":\n');
      expect(generatePrompt([runtimeRec({ ...evidence, elementId: null })]))
        .toContain('The button that says "Get started" labeled "Start now":\n');
      expect(generatePrompt([runtimeRec({ ...evidence, elementId: null, text: null, ariaLabel: null })]))
        .toContain('The button with the props variant="primary" located at main > button.cta:\n');
    });

    it("does not repeat the element ID as props", () => {
      const out = generatePrompt([runtimeRec({ ...evidence, text: null, ariaLabel: null, props: "id:cta" })]);

      expect(out).toContain('The button with the id "cta" located at main > button.cta:\n');
      expect(out).not.toContain("id:cta");
    });

    it("names only the source and one example when an edit applies to every rendered item", () => {
      const out = generatePrompt([rec({
        cid: "Link", file: "src/Nav.tsx", line: 8, column: 3, property: "color", rawValue: "blue",
        scope: "source-site", sourceInstanceCount: 3, sourceEvidence: { ...evidence, tagName: "a" },
      })]);

      expect(out).toContain('Every link rendered from src/Nav.tsx:8:3 (for example, the one that says "Get started"):\n');
      expect(out).not.toContain("cta");
      expect(out).not.toContain("main > button.cta");
    });
  });
});

describe("detectFramework", () => {
  it("defaults to React + CSS custom properties when no adapter is present", () => {
    expect(detectFramework([])).toEqual({ framework: "React", stylingSystem: "CSS custom properties", stylingDialects: [] });
    expect(detectFramework([{ name: "--x", value: "1", source: "a.css" }])).toEqual({
      framework: "React",
      stylingSystem: "CSS custom properties",
      stylingDialects: [],
    });
  });

  it("detects vanilla-extract (sprinkles) when any token carries that adapter", () => {
    const tokens: TokenEntry[] = [
      { name: "--x", value: "1", source: "a.css", adapter: "vanilla-extract" },
      { name: "--y", value: "2", source: "b.css" },
    ];
    expect(detectFramework(tokens)).toEqual({
      framework: "React",
      stylingSystem: "vanilla-extract (sprinkles)",
      stylingDialects: ["vanilla-extract"],
    });
  });

  it("detects tailwind v3 / v4", () => {
    expect(detectFramework([{ name: "--x", value: "1", source: "a", adapter: "tailwind-v3" }]).stylingSystem).toBe(
      "Tailwind v3",
    );
    expect(detectFramework([{ name: "--x", value: "1", source: "a", adapter: "tailwind-v4" }]).stylingSystem).toBe(
      "Tailwind v4",
    );
  });
});

describe("wrap prompts", () => {
  const pricingSection = site("Pricing", "src/pages/Pricing.tsx:40:5", "Starter Pro Billed yearly");

  function wrapAround(id: string, targets: StructuralWrap["targets"], extra: Partial<StructuralWrap> = {}): StructuralWrap {
    return { id, kind: "wrap", targets, parent: pricingSection, parentTag: "section", ...extra };
  }

  const planCardThroughNote = wrapAround("wrap-1", [
    { target: site("PlanCard", "src/ui/PlanCard.tsx:5:3", "Starter"), name: "PlanCard", site: "src/pages/Pricing.tsx:42:7" },
    { target: site("Pricing", "src/pages/Pricing.tsx:48:7", "Billed yearly"), name: "p", site: "src/pages/Pricing.tsx:48:7" },
  ]);

  function wrapperStyles(wrapId: string, declarations: Record<string, string>): ElementChangeRecord[] {
    return Object.entries(declarations).map(([property, value]) =>
      wrapperStyleRecord(wrapId, { property, value, oldRawValue: "normal" }));
  }

  it("asks to remove an element the page renders and keep what it holds in the parent", () => {
    const unwrap: StructuralUnwrap = {
      id: "unwrap-1",
      kind: "unwrap",
      target: site("Pricing", "src/pages/Pricing.tsx:41:5", "Starter Pro"),
      targetTag: "div",
      children: planCardThroughNote.targets,
      parent: pricingSection,
      parentTag: "section",
    };

    const out = generatePrompt([], undefined, [unwrap]);

    expect(out).toContain([
      "The div element in src/pages/Pricing.tsx:41:5 that says \"Starter Pro\":",
      "- Remove it but keep what's inside: the 2 elements it holds take its place, directly inside the <section> (src/pages/Pricing.tsx:40:5).",
    ].join("\n"));
  });

  it("asks for a wrapper around the authored JSX and states its styles, without choosing its markup", () => {
    const styles = wrapperStyles("wrap-1", {
      "display": "flex",
      "flex-direction": "column",
      "row-gap": "24px",
      "column-gap": "24px",
      "padding-top": "32px",
      "padding-right": "32px",
      "padding-bottom": "32px",
      "padding-left": "32px",
    });

    const out = generatePrompt(styles, undefined, [planCardThroughNote]);

    expect(out).toContain([
      "A new wrapper:",
      "- Wrap the <PlanCard> at line 42 through the <p> at line 48 in a new wrapper, inside the <section> (src/pages/Pricing.tsx:40:5).",
      "- Style the new wrapper: display: flex; flex-direction: column; gap: 24px; padding: 32px.",
    ].join("\n"));
    expect(out).not.toContain("<div");
    expect(out).not.toContain("nudge-ui");
    expect(out).not.toContain("from normal");
  });

  it("names one wrapped element, a range with its count, and a site in another file in full", () => {
    const single = wrapAround("wrap-1", [planCardThroughNote.targets[0]!]);
    expect(generatePrompt([], undefined, [single])).toContain(
      "- Wrap the <PlanCard> at line 42 in a new wrapper, inside the <section> (src/pages/Pricing.tsx:40:5).",
    );

    const three = wrapAround("wrap-1", [
      planCardThroughNote.targets[0]!,
      { target: site("Pricing", "src/pages/Pricing.tsx:45:7", "Pro"), name: "article", site: "src/pages/Pricing.tsx:45:7" },
      { target: site("Footnote", "src/ui/Footnote.tsx:3:3", "Billed yearly"), name: "small", site: "src/ui/Footnote.tsx:3:3" },
    ]);
    expect(generatePrompt([], undefined, [three])).toContain(
      "- Wrap the <PlanCard> at line 42 through the <small> at src/ui/Footnote.tsx:3:3 (3 elements) in a new wrapper, inside the <section> (src/pages/Pricing.tsx:40:5).",
    );
  });

  it("wraps a component's children where the component is used", () => {
    const wrap = wrapAround("wrap-1", [
      { target: site("Page", "src/Page.tsx:13:7", "Title"), name: "h2", site: "src/Page.tsx:13:7" },
      { target: site("Page", "src/Page.tsx:14:7", "Body"), name: "p", site: "src/Page.tsx:14:7" },
    ], {
      parent: site("Stack", "src/ui/Stack.tsx:8:10", "Title Body"),
      parentTag: "div",
      childrenOf: { callsiteId: "src/Page.tsx:12:5", componentName: "Stack" },
    });

    expect(generatePrompt([], undefined, [wrap])).toContain(
      "- Wrap the <h2> at line 13 through the <p> at line 14 in a new wrapper, inside the children of the <Stack> at src/Page.tsx:12:5.",
    );
  });

  it("describes a move into the wrapper, and a move of the wrapper itself, under the wrap", () => {
    const wrapper = { sourceSite: { cid: WRAPPER_CID, src: wrapperSource("wrap-1") }, locator: { kind: "evidence" as const, occurrence: 0, props: null, text: null } };
    const structural: StructuralChange[] = [
      planCardThroughNote,
      {
        id: "move-into",
        kind: "move",
        target: site("Pricing", "src/pages/Pricing.tsx:41:7", "Plans"),
        source: { parent: pricingSection },
        destination: { parent: wrapper, before: null },
        presentation: { sourceParentTag: "section", destinationParentTag: "div", fromIndex: 0, toIndex: 2 },
      },
      {
        id: "move-wrapper",
        kind: "move",
        target: wrapper,
        source: { parent: pricingSection },
        destination: { parent: site("Pricing", "src/pages/Pricing.tsx:30:3", "Pricing"), before: null },
        presentation: { sourceParentTag: "section", destinationParentTag: "main", fromIndex: 0, toIndex: 1 },
      },
    ];

    const out = generatePrompt([], undefined, structural);

    expect(out).toContain('- Move it from Pricing (src/pages/Pricing.tsx:40:5) into the new wrapper, at the end.');
    expect(out).toContain([
      "- Wrap the <PlanCard> at line 42 through the <p> at line 48 in a new wrapper, inside the <section> (src/pages/Pricing.tsx:40:5).",
      "- Move it from Pricing (src/pages/Pricing.tsx:40:5) into Pricing (src/pages/Pricing.tsx:30:3), at the end.",
    ].join("\n"));
    expect(countPromptChanges([], structural)).toBe(3);
  });

  it("numbers several wrappers so later lines can tell them apart", () => {
    const second = wrapAround("wrap-2", [
      { target: site("Pricing", "src/pages/Pricing.tsx:50:7", "FAQ"), name: "aside", site: "src/pages/Pricing.tsx:50:7" },
    ], { parent: { sourceSite: { cid: WRAPPER_CID, src: wrapperSource("wrap-1") }, locator: { kind: "evidence", occurrence: 0, props: null, text: null } } });

    const out = generatePrompt(wrapperStyles("wrap-2", { "padding-top": "8px" }), undefined, [planCardThroughNote, second]);

    expect(out).toContain("New wrapper 1:\n- Wrap the <PlanCard> at line 42");
    expect(out).toContain([
      "New wrapper 2:",
      "- Wrap the <aside> at src/pages/Pricing.tsx:50:7 in a new wrapper, inside new wrapper 1.",
      "- Style new wrapper 2: padding-top: 8px.",
    ].join("\n"));
  });

  it("states interaction-state styles on their own line", () => {
    const hover = { ...wrapperStyles("wrap-1", { "background-color": "rgb(240, 240, 240)" })[0]!, state: "hover" as const };

    expect(generatePrompt([hover], undefined, [planCardThroughNote])).toContain(
      "- On hover, style the new wrapper: background-color: rgb(240, 240, 240).",
    );
  });

  it("keeps styles for a wrapper with no wrap in the draft as an ordinary element", () => {
    const out = generatePrompt(wrapperStyles("gone", { "padding-top": "8px" }), undefined, []);

    expect(out).toContain("- Change padding-top from normal to 8px.");
    expect(out).not.toContain("new wrapper");
  });
});
