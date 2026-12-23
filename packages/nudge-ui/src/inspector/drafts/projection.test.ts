// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { activateIframeWorkspace, addCanvasIteration, hydrateCanvasStore } from "../canvas/canvasStore.ts";
import { computeProjectionForCard, resetProjectionRevision, registerCardFrame, unregisterCardFrame, sendProjectionToCard, projectDraftToDocument, projectSourceMoves, projectToAllReadyCards, recordCanvasProjectionApplied, getCanonicalFrameProjection } from "../canvas/projection.ts";
import type { TextContentChangeRecord } from "../changes/types.ts";
import { getTextContentChangeDiagnostics, recordCanvasTextProjectionReports, resetTextProjectionState } from "../projection/textProjection.ts";
import { loadDrafts, activateDraftForCard, appendChanges, getDraftForCard, relocateDrafts, resetDrafts, subscribeActiveDraftChanges } from "./store.ts";

const artifactId = "550e8400-e29b-41d4-a716-446655440000";
function text(id: string): TextContentChangeRecord {
  return {
    kind: "text-content", id, selector: '[data-cid="Heading"]',
    target: { sourceSite: { cid: "Heading", src: "src/Heading.tsx:1:1" }, occurrence: 0, props: null, ariaLabel: null, beforeText: "Before" },
    source: { file: "src/Heading.tsx", line: 1, column: 1, component: "Heading" },
    before: "Before", after: id, authoredAs: "literal",
  };
}

beforeEach(() => {
  document.documentElement.setAttribute("data-nudge-ui-editor", "");
  resetDrafts(); resetProjectionRevision(); resetTextProjectionState();
  hydrateCanvasStore([], { x: 0, y: 0, zoom: 1 });
});
afterEach(() => {
  document.documentElement.removeAttribute("data-nudge-ui-editor");
  resetDrafts();
  resetTextProjectionState();
});

function frames() {
  const live = activateIframeWorkspace(window.location.href, { width: 800, height: 600 })!;
  loadDrafts("projection", { persistent: false });
  activateDraftForCard(live.id);
  appendChanges([text("live-text")]);
  const iteration = addCanvasIteration(live.id, artifactId)!;
  return { live, iteration };
}

it("accepts an inactive iteration's reports against its own projection and shows them only for that draft", () => {
  const { live, iteration } = frames();
  activateDraftForCard(iteration.id);
  appendChanges([text("iteration-text")]);
  const iterationPlan = computeProjectionForCard(iteration.id);
  activateDraftForCard(live.id);
  recordCanvasTextProjectionReports(iteration.id, iterationPlan.revision, [{ changeId: "iteration-text", status: "missing" }], iterationPlan);
  expect(getTextContentChangeDiagnostics("iteration-text")).toEqual([]);
  activateDraftForCard(iteration.id);
  expect(getTextContentChangeDiagnostics("iteration-text")).toMatchObject([{ status: "missing" }]);
  appendChanges([{ ...text("iteration-text"), after: "Newer" }]);
  expect(getTextContentChangeDiagnostics("iteration-text")).toEqual([]);
});

it("keeps draft revisions and cached plans stable when changing selection", () => {
  const { live, iteration } = frames();
  const draft = getDraftForCard(live.id)!;
  const plan = computeProjectionForCard(live.id);
  activateDraftForCard(iteration.id);
  activateDraftForCard(live.id);
  expect(getDraftForCard(live.id)?.revision).toBe(draft.revision);
  expect(computeProjectionForCard(live.id)).toBe(plan);
});

it("starts a captured iteration without the source's pending edits", () => {
  const { live } = frames();
  const iteration = addCanvasIteration(live.id, "660e8400-e29b-41d4-a716-446655440000")!;
  expect(getDraftForCard(iteration.id)?.contents.changes).toEqual([]);
  expect(getDraftForCard(live.id)?.target).toEqual({ kind: "application" });
  expect(getDraftForCard(iteration.id)?.target.kind).toBe("html");
});

it("restores the owning draft with a newer renderer revision after a temporary projection", async () => {
  const { live } = frames();
  const iframe = document.createElement("iframe");
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument!;
  const postMessage = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => undefined);
  registerCardFrame(live.id, iframe);
  try {
    sendProjectionToCard(live, iframe);
    const pending = projectDraftToDocument(doc, { changes: [], structuralChanges: [] });
    const temporary = postMessage.mock.calls.at(-1)![0];
    projectToAllReadyCards();
    const canonical = postMessage.mock.calls.at(-1)![0];
    recordCanvasProjectionApplied(live.id, canonical.revision);

    expect(canonical.revision).toBeGreaterThan(temporary.revision);
    expect(canonical.textContentChanges).toMatchObject([{ after: "live-text" }]);
    await expect(pending).resolves.toBeNull();
  } finally {
    unregisterCardFrame(live.id);
    iframe.remove();
    vi.restoreAllMocks();
  }
});

it("rejects old reports when a frame registers a replacement document with unchanged intent", () => {
  const { live } = frames();
  const iframe = document.createElement("iframe");
  document.body.appendChild(iframe);
  vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => undefined);
  registerCardFrame(live.id, iframe);
  try {
    sendProjectionToCard(live, iframe);
    const previous = computeProjectionForCard(live.id);
    const replacement = document.implementation.createHTMLDocument("replacement");
    vi.spyOn(iframe, "contentDocument", "get").mockReturnValue(replacement);
    expect(getCanonicalFrameProjection(live.id, previous.revision)).toBeNull();
    registerCardFrame(live.id, iframe);
    sendProjectionToCard(live, iframe);
    expect(getCanonicalFrameProjection(live.id, previous.revision)).toBeNull();
    expect(computeProjectionForCard(live.id).revision).toBeGreaterThan(previous.revision);
  } finally {
    unregisterCardFrame(live.id);
    iframe.remove();
    vi.restoreAllMocks();
  }
});

it("sends moved positions to live frames with the moved edits, and never to an iteration", () => {
  const { live, iteration } = frames();
  const sent = [live, iteration].map(({ id }) => {
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    registerCardFrame(id, iframe);
    return { id, messages: vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => undefined).mock.calls };
  });
  const stop = subscribeActiveDraftChanges(projectToAllReadyCards);
  try {
    const moves = new Map([["src/Heading.tsx:1:1", "src/Heading.tsx:3:1"]]);
    projectSourceMoves(moves, () => relocateDrafts(moves));
    const [toLive, toIteration] = sent.map(({ messages }) => messages.at(-1)![0]);
    expect(toLive).toMatchObject({ sourceMoves: [...moves], textContentChanges: [{ target: { sourceSite: { src: "src/Heading.tsx:3:1" } } }] });
    expect(toIteration).not.toHaveProperty("sourceMoves");

    projectToAllReadyCards();
    expect(sent[0]!.messages.at(-1)![0]).not.toHaveProperty("sourceMoves");
  } finally {
    stop();
    for (const { id } of sent) unregisterCardFrame(id);
  }
});
