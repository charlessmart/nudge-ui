// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { textWithoutDeletes } from "../projection/deletePreview.ts";
import {
  validateReplaceStyles,
  handleReplaceStyles,
  getLastAppliedRevision,
  resetRendererRevision,
  startRendererProjectionDiagnostics,
} from "./rendererStylesheet.ts";
import { PROTOCOL_VERSION, setRendererIdentity, type ReplaceStylesMessage } from "./frameProtocol.ts";
import { resetStructuralDeleteProjection } from "../projection/structuralProjection.ts";

const SHEET_ID = "nudge-ui-styles";
const TEST_PROJECT = "http://localhost:5173";
const TEST_WORKSPACE = "ws-abc-123";
const TEST_CARD_ID = "card-1";

function makeMsg(overrides: Partial<ReplaceStylesMessage> = {}): ReplaceStylesMessage {
  return {
    type: "replace-styles",
    protocolVersion: PROTOCOL_VERSION,
    projectId: TEST_PROJECT,
    workspaceId: TEST_WORKSPACE,
    cardId: TEST_CARD_ID,
    css: ".foo { color: red; }",
    revision: 1,
    instanceOverrides: [],
    structuralChanges: [],
    textContentChanges: [],
    componentOverrides: [],
    ...overrides,
  };
}

describe("validateReplaceStyles", () => {
  it("accepts a valid message", () => {
    const result = validateReplaceStyles(makeMsg(), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);
    expect(result.valid).toBe(true);
  });

  it("rejects non-object messages", () => {
    const result = validateReplaceStyles(null, TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toBe("message is not an object");
  });

  it("rejects string messages", () => {
    const result = validateReplaceStyles("hello", TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);
    expect(result.valid).toBe(false);
  });

  it("rejects wrong protocol version", () => {
    const result = validateReplaceStyles(
      makeMsg({ protocolVersion: 999 }),
      TEST_PROJECT,
      TEST_WORKSPACE,
      TEST_CARD_ID,
    );
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toBe("protocol version mismatch");
  });

  it("rejects a v2 stylesheet projection without durable instance targets", () => {
    const legacy = { ...makeMsg(), protocolVersion: 2 };
    delete (legacy as Partial<ReplaceStylesMessage>).instanceOverrides;
    const result = validateReplaceStyles(legacy, TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);
    expect(result).toEqual({ valid: false, reason: "protocol version mismatch" });
  });

  it("rejects wrong message type", () => {
    const msg = { ...makeMsg(), type: "frame-ready" };
    const result = validateReplaceStyles(msg as unknown as ReplaceStylesMessage, TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toBe("not a replace-styles message");
  });

  it("rejects mismatched project ID", () => {
    const result = validateReplaceStyles(
      makeMsg({ projectId: "http://other:9999" }),
      TEST_PROJECT,
      TEST_WORKSPACE,
      TEST_CARD_ID,
    );
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toBe("project ID mismatch");
  });

  it("rejects mismatched workspace ID", () => {
    const result = validateReplaceStyles(
      makeMsg({ workspaceId: "other-ws" }),
      TEST_PROJECT,
      TEST_WORKSPACE,
      TEST_CARD_ID,
    );
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toBe("workspace ID mismatch");
  });

  it("rejects mismatched card ID", () => {
    const result = validateReplaceStyles(
      makeMsg({ cardId: "card-other" }),
      TEST_PROJECT,
      TEST_WORKSPACE,
      TEST_CARD_ID,
    );
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toBe("card ID mismatch");
  });

  it("rejects missing revision", () => {
    const msg = { ...makeMsg() };
    delete (msg as Partial<ReplaceStylesMessage>).revision;
    const result = validateReplaceStyles(msg as unknown as ReplaceStylesMessage, TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toBe("revision is not a non-negative safe integer");
  });

  it("rejects non-finite and negative revisions", () => {
    for (const revision of [Number.NaN, Number.POSITIVE_INFINITY, -1, Number.MAX_SAFE_INTEGER + 1]) {
      const result = validateReplaceStyles(
        makeMsg({ revision }),
        TEST_PROJECT,
        TEST_WORKSPACE,
        TEST_CARD_ID,
      );
      expect(result.valid).toBe(false);
    }
  });

  it("rejects missing css", () => {
    const msg = { ...makeMsg() };
    delete (msg as Partial<ReplaceStylesMessage>).css;
    const result = validateReplaceStyles(msg as unknown as ReplaceStylesMessage, TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toBe("css is not a string");
  });

  it("rejects a projection without a structural snapshot", () => {
    const msg = { ...makeMsg() } as Partial<ReplaceStylesMessage>;
    delete msg.structuralChanges;
    const result = validateReplaceStyles(msg, TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);
    expect(result).toEqual({ valid: false, reason: "structural changes are invalid" });
  });

  it("rejects malformed rendered-text projection records", () => {
    const valid = {
      kind: "text-content",
      id: "text-1",
      target: {
        sourceSite: { cid: "Copy", src: "src/Copy.tsx:8:3" },
        occurrence: 0,
        props: null,
        ariaLabel: null,
        beforeText: "Original",
      },
      source: { file: "src/Copy.tsx", line: 8, column: 3, component: "Copy" },
      selector: '[data-cid="Copy"]',
      before: "Original",
      after: "Updated",
      authoredAs: "literal",
    } as const;
    expect(validateReplaceStyles(makeMsg({ textContentChanges: [valid] }), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID).valid).toBe(true);
    const missing = { ...makeMsg() } as Partial<ReplaceStylesMessage>;
    delete missing.textContentChanges;
    expect(validateReplaceStyles(missing, TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID)).toEqual({ valid: false, reason: "text content changes are invalid" });
    expect(validateReplaceStyles(makeMsg({ textContentChanges: [valid, { ...valid, after: "Again" }] }), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID)).toEqual({ valid: false, reason: "text content changes are invalid" });
    expect(validateReplaceStyles(makeMsg({
      textContentChanges: [{ ...valid, target: { ...valid.target, beforeText: "Different" } }],
    }), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID)).toEqual({ valid: false, reason: "text content changes are invalid" });
    expect(validateReplaceStyles(makeMsg({
      textContentChanges: [{ ...valid, marker: "forbidden" }],
    } as unknown as Partial<ReplaceStylesMessage>), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID)).toEqual({ valid: false, reason: "text content changes are invalid" });
  });

  it("rejects document-local fields on instance overrides", () => {
    const validOverride: ReplaceStylesMessage["instanceOverrides"][number] = {
      id: "override-1",
      target: {
        sourceSite: { cid: "Item", src: "src/App.tsx:5:3" },
        locator: { kind: "evidence", occurrence: 1, props: null, text: "Two" },
      },
    };
    expect(validateReplaceStyles(
      makeMsg({ instanceOverrides: [validOverride] }),
      TEST_PROJECT,
      TEST_WORKSPACE,
      TEST_CARD_ID,
    ).valid).toBe(true);
    const withDocumentLocalKey = {
      ...validOverride,
      elementId: "document-local",
    } as unknown as ReplaceStylesMessage["instanceOverrides"][number];
    expect(validateReplaceStyles(
      makeMsg({ instanceOverrides: [withDocumentLocalKey] }),
      TEST_PROJECT,
      TEST_WORKSPACE,
      TEST_CARD_ID,
    )).toEqual({ valid: false, reason: "instance overrides are invalid" });
  });

  it("rejects physical DOM data in a structural delete", () => {
    const result = validateReplaceStyles(makeMsg({
      structuralChanges: [{
        id: "delete-1",
        kind: "delete",
        target: {
          sourceSite: { cid: "Item", src: "src/App.tsx:5:3" },
          locator: { kind: "evidence", occurrence: 0, props: null, text: "One" },
        },
        placeholder: "never-serialised",
      }] as unknown as ReplaceStylesMessage["structuralChanges"],
    }), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);
    expect(result).toEqual({ valid: false, reason: "structural changes are invalid" });
  });

  it("rejects physical DOM data in a structural move", () => {
    const result = validateReplaceStyles(makeMsg({
      structuralChanges: [{
        id: "move-1",
        kind: "move",
        target: { sourceSite: { cid: "Item", src: "src/App.tsx:5:3" }, locator: { kind: "evidence", occurrence: 0, props: null, text: "One" } },
        destination: {
          parent: { sourceSite: { cid: "List", src: "src/App.tsx:4:1" }, locator: { kind: "evidence", occurrence: 0, props: null, text: "OneTwo" } },
          before: null,
        },
        node: "never-serialised",
      }] as unknown as ReplaceStylesMessage["structuralChanges"],
    }), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);
    expect(result).toEqual({ valid: false, reason: "structural changes are invalid" });
  });

  it("rejects a structural move without the durable destination references", () => {
    const result = validateReplaceStyles(makeMsg({
      structuralChanges: [{
        id: "move-1",
        kind: "move",
        target: { sourceSite: { cid: "Item", src: "src/App.tsx:5:3" }, locator: { kind: "evidence", occurrence: 0, props: null, text: "One" } },
      }] as unknown as ReplaceStylesMessage["structuralChanges"],
    }), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);
    expect(result).toEqual({ valid: false, reason: "structural changes are invalid" });
  });
});

describe("handleReplaceStyles", () => {
  beforeEach(() => {
    resetRendererRevision();
    resetStructuralDeleteProjection();
    document.getElementById(SHEET_ID)?.remove();
    document.body.replaceChildren();
  });

  afterEach(() => {
    document.getElementById(SHEET_ID)?.remove();
  });

  it("applies CSS to the managed stylesheet on first call", () => {
    const applied = handleReplaceStyles(makeMsg({ revision: 1 }), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);
    expect(applied).toBe(true);

    const el = document.getElementById(SHEET_ID) as HTMLStyleElement | null;
    expect(el).not.toBeNull();
    expect(el!.textContent).toContain(".foo { color: red; }");
    expect(getLastAppliedRevision()).toBe(1);
  });

  it("tags a saved edit's element with its generated identity so the managed rule matches", () => {
    document.body.innerHTML = '<main class="hero"><h1 class="title">Charles Smart.</h1><p>Intro</p></main>';
    const css = '[data-cid="nudge-ui-runtime-7"][data-src="nudge-ui:unknown:7"] { font-weight: 700; }';
    const applied = handleReplaceStyles(makeMsg({
      css,
      runtimeIdentities: [{
        cid: "nudge-ui-runtime-7",
        src: "nudge-ui:unknown:7",
        tagName: "h1",
        text: "Charles Smart.",
        props: null,
        ariaLabel: null,
        domPath: "main.hero > h1.title",
        elementId: null, trail: null,
      }],
    }), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);

    expect(applied).toBe(true);
    expect(document.querySelector("h1")!.getAttribute("data-cid")).toBe("nudge-ui-runtime-7");
    expect(getComputedStyle(document.querySelector("h1")!).fontWeight).toBe("700");
  });

  it("rejects runtime identities that are not generated identities", () => {
    const result = validateReplaceStyles(makeMsg({
      runtimeIdentities: [{ cid: "Heading", src: null, tagName: "h1", text: null, props: null, ariaLabel: null, domPath: null, elementId: null, trail: null }],
    }), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);
    expect(result).toEqual({ valid: false, reason: "runtime identities are invalid" });
  });

  it("acknowledges the revision after applying the complete projection", () => {
    const postMessage = vi.spyOn(window.parent, "postMessage");
    setRendererIdentity({ projectId: TEST_PROJECT, workspaceId: TEST_WORKSPACE, cardId: TEST_CARD_ID });

    expect(handleReplaceStyles(makeMsg({ revision: 3 }), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID)).toBe(true);
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: "projection-applied",
      protocolVersion: PROTOCOL_VERSION,
      projectId: TEST_PROJECT,
      workspaceId: TEST_WORKSPACE,
      cardId: TEST_CARD_ID,
      revision: 3,
    }), window.location.origin);

    postMessage.mockRestore();
  });

  it("creates the stylesheet element if it does not exist", () => {
    expect(document.getElementById(SHEET_ID)).toBeNull();

    handleReplaceStyles(makeMsg({ revision: 1 }), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);

    const el = document.getElementById(SHEET_ID) as HTMLStyleElement | null;
    expect(el).not.toBeNull();
    expect(el!.getAttribute("data-nudge-ui")).toBe("managed");
  });

  it("resolves durable instance targets before applying their managed CSS", () => {
    document.body.innerHTML = `
      <button data-cid="Item" data-src="src/App.tsx:5:3">One</button>
      <button data-cid="Item" data-src="src/App.tsx:5:3">Two</button>`;
    const applied = handleReplaceStyles(makeMsg({
      css: '[data-cid="Item"][data-src="src/App.tsx:5:3"][data-projection-instance="override-1"] { color: blue; }',
      instanceOverrides: [{
        id: "override-1",
        target: {
          sourceSite: { cid: "Item", src: "src/App.tsx:5:3" },
          locator: { kind: "evidence", occurrence: 1, props: null, text: "Two" },
        },
      }],
    }), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);

    expect(applied).toBe(true);
    expect(document.querySelectorAll('[data-projection-instance="override-1"]')).toHaveLength(1);
    expect(document.querySelector('[data-projection-instance="override-1"]')?.textContent).toBe("Two");
  });

  describe("when a save moved code", () => {
    const buttons = (...items: [line: number, text: string][]) => items
      .map(([line, text]) => `<button data-cid="Item" data-src="src/App.tsx:${line}:3">${text}</button>`).join("");
    const edited = () => Array.from(document.querySelectorAll("button"))
      .filter((button) => getComputedStyle(button).color === "rgb(0, 0, 255)").map((button) => button.textContent);
    const moves: [string, string][] = [["src/App.tsx:5:3", "src/App.tsx:6:3"], ["src/App.tsx:6:3", "src/App.tsx:7:3"]];
    const editLines = (revision: number, lines: number[], sourceMoves?: [string, string][]) => handleReplaceStyles(makeMsg({
      css: lines.map((line) => `[data-cid="Item"][data-src="src/App.tsx:${line}:3"] { color: blue; }`).join(""),
      revision,
      ...(sourceMoves ? { sourceMoves } : {}),
    }), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);
    /** What React does for a new first item of the same type: it reuses the elements and leaves their unchanged positions alone. */
    const addItemAbove = async () => {
      const [first, second] = document.querySelectorAll("button");
      first!.textContent = "New";
      second!.textContent = "One";
      document.body.insertAdjacentHTML("beforeend", buttons([7, "Two"]));
      await Promise.resolve();
    };

    beforeEach(() => {
      document.body.innerHTML = buttons([5, "One"], [6, "Two"]);
      editLines(1, [6]);
    });

    it("keeps the edit on its element before, during and after the page's update", async () => {
      expect(editLines(2, [7], moves)).toBe(true);
      expect(edited()).toEqual(["Two"]);
      expect(getLastAppliedRevision()).toBe(1);

      await addItemAbove();
      expect(edited()).toEqual(["Two"]);
      expect(getLastAppliedRevision()).toBe(2);
    });

    it("shows an edit made in the meantime with the update", async () => {
      editLines(2, [7], moves);
      editLines(3, [6, 7]);
      expect(edited()).toEqual(["Two"]);
      await addItemAbove();
      expect(edited()).toEqual(["One", "Two"]);
    });

    it.each([
      ["the page already shows the new code", [[6, "One"], [7, "Two"]], moves, 7],
      ["nothing on the page moved", [[20, "One"], [21, "Two"]], moves, 21],
      ["two elements traded places", [[5, "One"], [6, "Two"]], [["src/App.tsx:5:3", "src/App.tsx:6:3"], ["src/App.tsx:6:3", "src/App.tsx:5:3"]], 6],
    ] as [string, [number, string][], [string, string][], number][])("applies at once when %s", (_name, page, sourceMoves, line) => {
      document.body.innerHTML = buttons(...page);
      editLines(2, [line], sourceMoves);
      expect(getLastAppliedRevision()).toBe(2);
      expect(edited()).toEqual(["Two"]);
    });

    it("stops waiting when no update comes", () => {
      vi.useFakeTimers();
      try {
        editLines(2, [5], moves);
        expect(edited()).toEqual(["Two"]);
        vi.advanceTimersByTime(5_000);
        expect(edited()).toEqual(["One"]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("rejects moves that are not pairs of positions", () => {
      const result = validateReplaceStyles({ ...makeMsg(), sourceMoves: [["src/App.tsx:5:3"]] }, TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);
      expect(result).toEqual({ valid: false, reason: "source moves are invalid" });
    });
  });

  it("resolves each structural delete in this renderer without broadening a repeated source site", () => {
    document.body.innerHTML = `
      <button data-cid="Item" data-src="src/App.tsx:5:3">One</button>
      <button data-cid="Item" data-src="src/App.tsx:5:3">Two</button>`;

    const applied = handleReplaceStyles(makeMsg({
      structuralChanges: [{
        id: "delete-2",
        kind: "delete",
        target: {
          sourceSite: { cid: "Item", src: "src/App.tsx:5:3" },
          locator: { kind: "evidence", occurrence: 1, props: null, text: "Two" },
        },
      }],
    }), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);

    expect(applied).toBe(true);
    expect(textWithoutDeletes(document.body)).toContain("One");
    expect(textWithoutDeletes(document.body)).not.toContain("Two");
  });

  it("reports application, and a delete whose element the application replaced as missing", async () => {
    const postMessage = vi.spyOn(window.parent, "postMessage");
    setRendererIdentity({ projectId: TEST_PROJECT, workspaceId: TEST_WORKSPACE, cardId: TEST_CARD_ID });
    startRendererProjectionDiagnostics();
    document.body.innerHTML = '<button data-cid="Item" data-src="src/App.tsx:5:3">Two</button>';

    handleReplaceStyles(makeMsg({
      revision: 7,
      structuralChanges: [{
        id: "delete-2",
        kind: "delete",
        target: {
          sourceSite: { cid: "Item", src: "src/App.tsx:5:3" },
          locator: { kind: "evidence", occurrence: 0, props: null, text: "Two" },
        },
      }],
    }), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);

    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: "structural-projection-report",
      revision: 7,
      reports: [{ changeId: "delete-2", status: "applied" }],
    }), window.location.origin);

    const replacement = document.createElement("button");
    replacement.textContent = "Application replacement";
    document.querySelector("button")!.replaceWith(replacement);
    await Promise.resolve();

    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: "structural-projection-report",
      revision: 7,
      reports: [{ changeId: "delete-2", status: "missing", reason: "target" }],
    }), window.location.origin);
    expect(document.body.textContent).toContain("Application replacement");
    postMessage.mockRestore();
  });

  it("resolves a structural move locally using only durable target and anchor references", () => {
    document.body.innerHTML = `
      <section data-cid="List" data-src="src/App.tsx:4:1">
        <button data-cid="Item" data-src="src/App.tsx:5:3">One</button>
        <button data-cid="Item" data-src="src/App.tsx:5:3">Two</button>
        <button data-cid="Item" data-src="src/App.tsx:5:3">Three</button>
      </section>`;

    const applied = handleReplaceStyles(makeMsg({
      structuralChanges: [{
        id: "move-2",
        kind: "move",
        target: {
          sourceSite: { cid: "Item", src: "src/App.tsx:5:3" },
          locator: { kind: "evidence", occurrence: 1, props: null, text: "Two" },
        },
        source: {
          parent: {
            sourceSite: { cid: "List", src: "src/App.tsx:4:1" },
            locator: { kind: "evidence", occurrence: 0, props: null, text: "One Two Three" },
          },
        },
        destination: {
          parent: {
            sourceSite: { cid: "List", src: "src/App.tsx:4:1" },
            locator: { kind: "evidence", occurrence: 0, props: null, text: "One Two Three" },
          },
          before: {
            sourceSite: { cid: "Item", src: "src/App.tsx:5:3" },
            locator: { kind: "evidence", occurrence: 0, props: null, text: "One" },
          },
        },
        presentation: { sourceParentTag: "section", destinationParentTag: "section", fromIndex: 1, toIndex: 0 },
      }],
    }), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);

    expect(applied).toBe(true);
    expect(Array.from(document.querySelector("section")!.children).map((element) => element.textContent))
      .toEqual(["Two", "One", "Three"]);
  });

  it("accepts a delete-only revision after an already-ready renderer accepted empty CSS", () => {
    document.body.innerHTML = `
      <button data-cid="Item" data-src="src/App.tsx:5:3">One</button>
      <button data-cid="Item" data-src="src/App.tsx:5:3">Two</button>`;

    expect(handleReplaceStyles(makeMsg({ css: "", revision: 1 }), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID))
      .toBe(true);
    expect(handleReplaceStyles(makeMsg({
      css: "",
      revision: 2,
      structuralChanges: [{
        id: "delete-2",
        kind: "delete",
        target: {
          sourceSite: { cid: "Item", src: "src/App.tsx:5:3" },
          locator: { kind: "evidence", occurrence: 1, props: null, text: "Two" },
        },
      }],
    }), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID)).toBe(true);

    expect(textWithoutDeletes(document.body)).toContain("One");
    expect(textWithoutDeletes(document.body)).not.toContain("Two");
    expect(getLastAppliedRevision()).toBe(2);
  });

  it("applies CSS for a newer revision", () => {
    handleReplaceStyles(
      makeMsg({ revision: 1, css: ".a { color: red; }" }),
      TEST_PROJECT,
      TEST_WORKSPACE,
      TEST_CARD_ID,
    );

    const applied = handleReplaceStyles(
      makeMsg({ revision: 2, css: ".b { color: blue; }" }),
      TEST_PROJECT,
      TEST_WORKSPACE,
      TEST_CARD_ID,
    );

    expect(applied).toBe(true);
    const el = document.getElementById(SHEET_ID) as HTMLStyleElement;
    expect(el.textContent).toContain(".b { color: blue; }");
    expect(el.textContent).not.toContain(".a { color: red; }");
  });

  it("rejects an older or equal revision", () => {
    handleReplaceStyles(makeMsg({ revision: 5 }), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);

    const applied = handleReplaceStyles(makeMsg({ revision: 3 }), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);
    expect(applied).toBe(false);
  });

  it("rejects same revision", () => {
    handleReplaceStyles(makeMsg({ revision: 5 }), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);

    const applied = handleReplaceStyles(makeMsg({ revision: 5 }), TEST_PROJECT, TEST_WORKSPACE, TEST_CARD_ID);
    expect(applied).toBe(false);
  });

  it("returns false on invalid message", () => {
    const applied = handleReplaceStyles(
      makeMsg({ projectId: "http://wrong" }),
      TEST_PROJECT,
      TEST_WORKSPACE,
      TEST_CARD_ID,
    );
    expect(applied).toBe(false);
  });

  it("drops the entire message when one instance override carries document-local state", () => {
    const applied = handleReplaceStyles(
      makeMsg({
        revision: 1,
        css: ".a { color: red; }",
        instanceOverrides: [{
          id: "override-1",
          target: {
            sourceSite: { cid: "Item", src: "src/App.tsx:5:3" },
            locator: { kind: "evidence", occurrence: 1, props: null, text: "Two" },
          },
          elementId: "document-local",
        }] as unknown as ReplaceStylesMessage["instanceOverrides"],
      }),
      TEST_PROJECT,
      TEST_WORKSPACE,
      TEST_CARD_ID,
    );
    expect(applied).toBe(false);
    expect(document.getElementById(SHEET_ID)).toBeNull();
    expect(getLastAppliedRevision()).toBe(-1);
  });

  it("overwrites all previous rules on each call", () => {
    handleReplaceStyles(
      makeMsg({ revision: 1, css: ".a { color: red; } .b { margin: 0; }" }),
      TEST_PROJECT,
      TEST_WORKSPACE,
      TEST_CARD_ID,
    );

    const el = document.getElementById(SHEET_ID) as HTMLStyleElement;
    expect(el.textContent).toContain(".a { color: red; }");
    expect(el.textContent).toContain(".b { margin: 0; }");

    handleReplaceStyles(
      makeMsg({ revision: 2, css: ".c { padding: 10px; }" }),
      TEST_PROJECT,
      TEST_WORKSPACE,
      TEST_CARD_ID,
    );

    expect(el.textContent).toContain(".c { padding: 10px; }");
    expect(el.textContent).not.toContain(".a");
    expect(el.textContent).not.toContain(".b");
  });

  it("handles empty CSS cleanly", () => {
    handleReplaceStyles(
      makeMsg({ revision: 1, css: ".a { color: red; }" }),
      TEST_PROJECT,
      TEST_WORKSPACE,
      TEST_CARD_ID,
    );

    handleReplaceStyles(
      makeMsg({ revision: 2, css: "" }),
      TEST_PROJECT,
      TEST_WORKSPACE,
      TEST_CARD_ID,
    );

    const el = document.getElementById(SHEET_ID) as HTMLStyleElement;
    expect(el.textContent).toBe("");
  });
});
