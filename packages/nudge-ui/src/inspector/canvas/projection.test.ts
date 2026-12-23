// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  computeProjectionForCard,
  getCanonicalFrameProjection,
  getCanvasPreviewDocument,
  invalidateCanvasPreviewDocument,
  resetProjectionRevision,
  registerCardFrame,
  registerCardFrameSource,
  unregisterCardFrame,
  findCanvasFrameBySource,
  getRegisteredFrames,
  getCanvasProjectionStatus,
  isCanvasCanonicalProjectionRevisionCurrent,
  isCanvasProjectionRevisionCurrent,
  projectToAllReadyCards,
  projectDraftToDocument,
  recordCanvasProjectionApplied,
  restoreCanonicalFrameProjection,
  sendProjectionToCard,
} from "./projection.ts";
import { activateIframeWorkspace, hydrateCanvasStore } from "./canvasStore.ts";
import { appendChange, clearActiveDraft, getPendingRules } from "../drafts/store.ts";
import { changeKey } from "../changes/model.ts";
import {
  beginPreviewAttempt,
  getPreviewDiagnostic,
  publishPreviewDiagnostic,
  resetPreviewDiagnostics,
} from "../changes/previewDiagnostics.ts";
import type { ElementChangeRecord } from "../changes/types.ts";
import type { TokenEntry } from "../../css/model/index.ts";
import { createStructuralDelete, createStructuralMove, resetStructuralDeleteProjection } from "../projection/structuralProjection.ts";

const COLOR_A: TokenEntry = { name: "--color-a", value: "#aaaaaa", source: "styles.css:1" };
const COLOR_B: TokenEntry = { name: "--color-b", value: "#bbbbbb", source: "styles.css:2" };

describe("projection", () => {
  beforeEach(() => {
    clearActiveDraft();
    resetPreviewDiagnostics();
    resetStructuralDeleteProjection();
    resetProjectionRevision();
    document.getElementById("nudge-ui-styles")?.remove();
    document.body.replaceChildren();
  });

  it("computeProjectionForCard returns CSS from pending rules", () => {
    appendChange({
      cid: "Button",
      file: "src/Button.tsx",
      line: 1,
      selector: '[data-cid="Button"][data-src*="src/Button.tsx:1"]',
      property: "background",
      oldToken: COLOR_A,
      newToken: COLOR_B,
      source: { file: "src/Button.tsx", line: 1, component: "Button" },
    });

    const { css, revision } = computeProjectionForCard("projection-test-card");
    expect(css).toContain("background: var(--color-b);");
    expect(revision).toBe(1);
  });

  it("computeProjectionForCard returns stable revision when CSS is unchanged", () => {
    appendChange({
      cid: "Button",
      file: "src/Button.tsx",
      line: 1,
      selector: '[data-cid="Button"][data-src*="src/Button.tsx:1"]',
      property: "background",
      oldToken: COLOR_A,
      newToken: COLOR_B,
      source: { file: "src/Button.tsx", line: 1, component: "Button" },
    });

    const r1 = computeProjectionForCard("projection-test-card");
    const r2 = computeProjectionForCard("projection-test-card");
    const r3 = computeProjectionForCard("projection-test-card");
    expect(r1.revision).toBe(1);
    expect(r2.revision).toBe(1);
    expect(r3.revision).toBe(1);
  });

  it("computeProjectionForCard increments revision when CSS changes", () => {
    const r1 = computeProjectionForCard("projection-test-card");
    expect(r1.revision).toBe(1);

    appendChange({
      cid: "Button",
      file: "src/Button.tsx",
      line: 1,
      selector: '[data-cid="Button"][data-src*="src/Button.tsx:1"]',
      property: "background",
      oldToken: COLOR_A,
      newToken: COLOR_B,
      source: { file: "src/Button.tsx", line: 1, component: "Button" },
    });

    const r2 = computeProjectionForCard("projection-test-card");
    expect(r2.revision).toBe(2);
  });

  it("computeProjectionForCard returns empty CSS when no changes exist", () => {
    const { css, revision } = computeProjectionForCard("projection-test-card");
    expect(css).toBe("");
    expect(revision).toBe(1);
  });

  it("computeProjectionForCard serializes token changes with media context", () => {
    appendChange({
      kind: "token",
      tokenName: "--color-text",
      file: "src/theme.css",
      line: 6,
      selector: ':root[data-theme="dark"]',
      property: "--color-text",
      rawValue: "#eeeeee",
      oldRawValue: "#dddddd",
      important: false,
      context: { wrappers: [{ kind: "media", params: "(prefers-color-scheme: dark)" }] },
      contextLabel: 'root[data-theme="dark"]',
      source: { file: "src/theme.css", line: 6, component: "Global token" },
    });

    const { css } = computeProjectionForCard("projection-test-card");
    expect(css).toContain("@media (prefers-color-scheme: dark)");
    expect(css).toContain("--color-text: #eeeeee");
  });

  it("clearActiveDraft produces empty projection", () => {
    appendChange({
      cid: "Button",
      file: "src/Button.tsx",
      line: 1,
      selector: '[data-cid="Button"]',
      property: "color",
      oldToken: null,
      newToken: null,
      rawValue: "red",
      source: { file: "src/Button.tsx", line: 1, component: "Button" },
    });

    expect(computeProjectionForCard("projection-test-card").css).not.toBe("");

    clearActiveDraft();
    expect(computeProjectionForCard("projection-test-card").css).toBe("");
  });

  it("revision never decreases", () => {
    appendChange({
      cid: "Button",
      file: "src/Button.tsx",
      line: 1,
      selector: '[data-cid="Button"][data-src*="src/Button.tsx:1"]',
      property: "background",
      oldToken: COLOR_A,
      newToken: COLOR_B,
      source: { file: "src/Button.tsx", line: 1, component: "Button" },
    });

    expect(computeProjectionForCard("projection-test-card").revision).toBe(1);
    clearActiveDraft();
    expect(computeProjectionForCard("projection-test-card").revision).toBe(2);
    expect(computeProjectionForCard("projection-test-card").revision).toBe(2);
  });

  it("increments the shared snapshot revision when structural delete intent changes", () => {
    const target = document.createElement("button");
    target.dataset.cid = "RepeatedItem";
    target.dataset.src = "src/App.tsx:12:5";
    target.textContent = "Repeated 2";
    document.body.append(target);

    const before = computeProjectionForCard("projection-test-card");
    createStructuralDelete(target, "delete-2");
    const after = computeProjectionForCard("projection-test-card");

    expect(before).toMatchObject({ css: "", revision: 1, structuralChanges: [] });
    expect(after.revision).toBe(2);
    expect(after.structuralChanges).toEqual([{
      id: "delete-2",
      kind: "delete",
      route: new URL("/", window.location.href).href,
      state: JSON.stringify({ hash: "", history: null, rendered: [] }),
      target: {
        sourceSite: { cid: "RepeatedItem", src: "src/App.tsx:12:5" },
        locator: {
          kind: "evidence", occurrence: 0, props: null, text: "Repeated 2", ariaLabel: null, unique: true,
        },
      },
    }]);
  });

  it("increments the shared snapshot revision for a move-only structural change", () => {
    const parent = document.createElement("section");
    parent.dataset.cid = "List";
    parent.dataset.src = "src/App.tsx:5:1";
    const first = document.createElement("button");
    first.dataset.cid = "Item";
    first.dataset.src = "src/App.tsx:6:1";
    first.textContent = "One";
    const second = document.createElement("button");
    second.dataset.cid = "Item";
    second.dataset.src = "src/App.tsx:6:1";
    second.textContent = "Two";
    parent.append(first, second);
    document.body.append(parent);

    const before = computeProjectionForCard("projection-test-card");
    createStructuralMove(second, { parent, before: first }, "move-2");
    const after = computeProjectionForCard("projection-test-card");

    expect(after.revision).toBe(before.revision + 1);
    expect(after.css).toBe("");
    expect(after.structuralChanges).toMatchObject([{ id: "move-2", kind: "move" }]);
  });

  it("frame registry tracks registered iframes", () => {
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);

    registerCardFrameSource("card-1", iframe);
    expect(findCanvasFrameBySource(iframe.contentWindow)).toEqual({
      cardId: "card-1",
      iframe,
    });
    expect(getRegisteredFrames().has("card-1")).toBe(false);
    registerCardFrame("card-1", iframe);
    expect(getRegisteredFrames().has("card-1")).toBe(true);
    expect(findCanvasFrameBySource(window)).toBeNull();
    unregisterCardFrame("card-1");
  });

  it("rotates the value-based preview session when a Canvas document is replaced", () => {
    const first = getCanvasPreviewDocument("card-session");

    invalidateCanvasPreviewDocument("card-session");

    const second = getCanvasPreviewDocument("card-session");
    expect(second.logicalDocument).toBe(first.logicalDocument);
    expect(second.sessionId).not.toBe(first.sessionId);
  });

  it("rejects a diagnostic from the replaced Canvas frame session", () => {
    const firstFrame = document.createElement("iframe");
    const secondFrame = document.createElement("iframe");
    document.body.append(firstFrame, secondFrame);
    registerCardFrame("card-reload", firstFrame);
    const firstDocument = getCanvasPreviewDocument("card-reload");
    const attempt = beginPreviewAttempt(firstDocument)!;
    const change = {
      cid: "Button",
      file: "src/Button.tsx",
      line: 1,
      selector: "[data-cid=Button]",
      property: "color",
      oldToken: null,
      newToken: null,
      rawValue: "red",
      source: { file: "src/Button.tsx", line: 1, component: "Button" },
    } satisfies ElementChangeRecord;
    publishPreviewDiagnostic(attempt, changeKey(change), {
      status: "conflict",
      requestedValue: "red",
      computedValue: "",
      reason: "target-missing",
    });

    registerCardFrame("card-reload", secondFrame);

    expect(getPreviewDiagnostic(changeKey(change), firstDocument.logicalDocument)).toBeUndefined();
    expect(publishPreviewDiagnostic(attempt, changeKey(change), {
      status: "conflict",
      requestedValue: "red",
      computedValue: "",
      reason: "target-missing",
    })).toBe(false);
    unregisterCardFrame("card-reload");
  });

  it("tracks sent and acknowledged revisions for each frame document", () => {
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    const frameWindow = iframe.contentWindow;
    if (!frameWindow || !iframe.contentDocument) throw new Error("iframe did not initialise");
    vi.spyOn(frameWindow, "postMessage").mockImplementation(() => undefined);

    registerCardFrame("card-1", iframe);
    expect(getCanvasProjectionStatus(iframe.contentDocument)).toEqual({
      sentRevision: -1,
      appliedRevision: -1,
    });

    sendProjectionToCard({ id: "card-1" }, iframe);

    expect(getCanvasProjectionStatus(iframe.contentDocument)).toEqual({
      sentRevision: 1,
      appliedRevision: -1,
    });
    recordCanvasProjectionApplied("card-1", 1);
    expect(getCanvasProjectionStatus(iframe.contentDocument)).toEqual({
      sentRevision: 1,
      appliedRevision: 1,
    });
    expect(isCanvasCanonicalProjectionRevisionCurrent(iframe.contentDocument, 1)).toBe(true);

    unregisterCardFrame("card-1");
  });

  it("keeps checking edits in a frame that finishes loading after its page said it was ready", () => {
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    if (!iframe.contentWindow) throw new Error("iframe did not initialise");
    vi.spyOn(iframe.contentWindow, "postMessage").mockImplementation(() => undefined);
    registerCardFrame("card-late", iframe);
    invalidateCanvasPreviewDocument("card-late");
    registerCardFrame("card-late", iframe);

    const revision = sendProjectionToCard({ id: "card-late" }, iframe)!;

    expect(getCanonicalFrameProjection("card-late", revision)).not.toBeNull();
    unregisterCardFrame("card-late");
  });

  it("does not classify a temporary verification projection as canonical", async () => {
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    if (!iframe.contentDocument || !iframe.contentWindow) throw new Error("iframe did not initialise");
    vi.spyOn(iframe.contentWindow, "postMessage").mockImplementation(() => undefined);
    registerCardFrame("card-temporary", iframe);
    sendProjectionToCard({ id: "card-temporary" }, iframe);
    recordCanvasProjectionApplied("card-temporary", 1);

    const pending = projectDraftToDocument(iframe.contentDocument, {
      changes: [], structuralChanges: [],
    });
    recordCanvasProjectionApplied("card-temporary", 2);

    await expect(pending).resolves.toBe(2);
    expect(isCanvasProjectionRevisionCurrent(iframe.contentDocument, 2)).toBe(true);
    expect(isCanvasCanonicalProjectionRevisionCurrent(iframe.contentDocument, 2)).toBe(false);
    unregisterCardFrame("card-temporary");
  });

  it("settles a canonical restore only after the renderer acknowledges it", async () => {
    hydrateCanvasStore([], { x: 0, y: 0, zoom: 1 });
    const card = activateIframeWorkspace(window.location.href, { width: 800, height: 600 })!;
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    if (!iframe.contentDocument || !iframe.contentWindow) throw new Error("iframe did not initialise");
    vi.spyOn(iframe.contentWindow, "postMessage").mockImplementation(() => undefined);
    registerCardFrame(card.id, iframe);
    const temporary = projectDraftToDocument(iframe.contentDocument, { changes: [], structuralChanges: [] });
    recordCanvasProjectionApplied(card.id, 1);
    await expect(temporary).resolves.toBe(1);

    let settled = false;
    const restore = restoreCanonicalFrameProjection(iframe.contentDocument).then(() => { settled = true; });
    await Promise.resolve();
    expect(settled, "The restore must wait for the renderer's acknowledgement").toBe(false);
    const { sentRevision } = getCanvasProjectionStatus(iframe.contentDocument)!;
    recordCanvasProjectionApplied(card.id, sentRevision);
    await restore;
    expect(settled).toBe(true);
    expect(isCanvasCanonicalProjectionRevisionCurrent(iframe.contentDocument, sentRevision)).toBe(true);
    unregisterCardFrame(card.id);
    hydrateCanvasStore([], { x: 0, y: 0, zoom: 1 });
  });

  it("rejects a temporary verification projection superseded by a canonical edit", async () => {
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    if (!iframe.contentDocument || !iframe.contentWindow) throw new Error("iframe did not initialise");
    vi.spyOn(iframe.contentWindow, "postMessage").mockImplementation(() => undefined);
    registerCardFrame("card-verification", iframe);

    const pending = projectDraftToDocument(iframe.contentDocument, {
      changes: [],
      structuralChanges: [],
    });
    sendProjectionToCard({ id: "card-verification" }, iframe);
    recordCanvasProjectionApplied("card-verification", 1);

    await expect(pending).resolves.toBeNull();
    unregisterCardFrame("card-verification");
  });

  it("ends temporary verification when its frame is disposed", async () => {
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    if (!iframe.contentDocument || !iframe.contentWindow) throw new Error("iframe did not initialise");
    vi.spyOn(iframe.contentWindow, "postMessage").mockImplementation(() => undefined);
    registerCardFrame("card-disposed", iframe);

    const pending = projectDraftToDocument(iframe.contentDocument, {
      changes: [],
      structuralChanges: [],
    });
    unregisterCardFrame("card-disposed");

    await expect(pending).resolves.toBeNull();
  });

  it("rejects an acknowledged revision after navigation replaces the frame document", () => {
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    const originalDocument = iframe.contentDocument;
    if (!originalDocument || !iframe.contentWindow) throw new Error("iframe did not initialise");
    vi.spyOn(iframe.contentWindow, "postMessage").mockImplementation(() => undefined);
    registerCardFrame("card-navigated", iframe);
    sendProjectionToCard({ id: "card-navigated" }, iframe);
    recordCanvasProjectionApplied("card-navigated", 1);
    expect(isCanvasProjectionRevisionCurrent(originalDocument, 1)).toBe(true);

    const replacementDocument = document.implementation.createHTMLDocument("replacement");
    vi.spyOn(iframe, "contentDocument", "get").mockReturnValue(replacementDocument);

    expect(isCanvasProjectionRevisionCurrent(originalDocument, 1)).toBe(false);
    unregisterCardFrame("card-navigated");
  });

  describe("revision ordering", () => {
    it("revision changes only when CSS changes", () => {
      const r1 = computeProjectionForCard("projection-test-card").revision;

      appendChange({
        cid: "Button",
        file: "src/Button.tsx",
        line: 1,
        selector: '[data-cid="Button"][data-src*="src/Button.tsx:1"]',
        property: "background",
        oldToken: null,
        newToken: null,
        rawValue: "blue",
        source: { file: "src/Button.tsx", line: 1, component: "Button" },
      });

      const r2 = computeProjectionForCard("projection-test-card").revision;
      expect(r2).toBeGreaterThan(r1);
    });


  });
});
