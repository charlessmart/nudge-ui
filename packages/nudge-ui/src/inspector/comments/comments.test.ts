// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { captureRenderedInstance } from "../projection/renderedInstance.ts";
import { generatePrompt } from "../prompt/generatePrompt.ts";
import { commentFingerprint, commentViewport, placeCommentElement, resolveCommentElement } from "./element.ts";
import { clearComments, commentRoute, getComments, getCommentsForTarget, loadComments, markCommentsHandedOff, removeComment, saveComment, type ElementComment } from "./store.ts";
import { applicationTarget, htmlTarget } from "../drafts/model.ts";
import { reconcileComments, type CommentProjectionTransport } from "./verification.ts";

const transport: CommentProjectionTransport = {
  projectDraftToDocument: vi.fn(async () => 1),
  isCanvasProjectionRevisionCurrent: () => true,
};

function target(text = "Save"): HTMLButtonElement {
  const button = document.createElement("button");
  button.dataset.cid = "SaveButton";
  button.dataset.src = "src/App.tsx:10:3";
  button.textContent = text;
  document.body.append(button);
  return button;
}

function comment(element: HTMLElement, note = "Make this easier to find"): ElementComment {
  return {
    id: crypto.randomUUID(), route: commentRoute(document), target: captureRenderedInstance(element)!,
    tag: "button", note, baseline: commentFingerprint(element), viewport: commentViewport(document), handedOff: false,
  };
}

beforeEach(() => {
  for (const item of getComments()) removeComment(item.id);
  document.body.innerHTML = "";
});

describe("element comments", () => {
  it("exports a comment-only prompt with the note, page, and target evidence", () => {
    saveComment(comment(target(), "Change Save to Publish"));
    const prompt = generatePrompt([]);
    expect(prompt).toContain('The button in src/App.tsx:10:3 that says "Save":');
    expect(prompt).toContain('"Change Save to Publish"');
    expect(prompt).toContain(`(page: ${document.location.href})`);
  });

  it("sends and clears the notes of every live page together, and keeps an HTML iteration's notes apart", () => {
    const saved = comment(target());
    const page = { ...saved, id: "page", route: "http://localhost:3000/playground?nudge-ui=on#section" };
    const other = { ...saved, id: "other", route: "http://localhost:3000/examples" };
    const iteration = { ...saved, id: "iteration", route: "http://localhost:3000/__nudge_ui__/artifacts/11111111-1111-1111-1111-111111111111/document.html" };
    for (const note of [page, other, iteration]) saveComment(note);
    expect(getCommentsForTarget(applicationTarget())).toEqual([page, other]);
    expect(getCommentsForTarget(htmlTarget("11111111-1111-1111-1111-111111111111"))).toEqual([iteration]);
    clearComments(applicationTarget());
    expect(getComments()).toEqual([iteration]);
  });

  it("persists notes and their handoff status in local storage", () => {
    const saved = comment(target());
    saveComment(saved);
    markCommentsHandedOff([saved]);
    const key = Object.keys(localStorage).find((key) => key.endsWith(":comments:v1"))!;
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual([{ ...saved, handedOff: true }]);
  });

  it("resolves a handed-off note when its uniquely identified target changes", async () => {
    const button = target();
    const saved = comment(button);
    saveComment(saved);
    markCommentsHandedOff([saved]);
    button.textContent = "Publish";
    await reconcileComments(document, transport);
    expect(getComments()).toEqual([]);
  });

  it("keeps a handed-off note while its target is on its way to another look", async () => {
    const button = target();
    const saved = comment(button);
    saveComment(saved);
    markCommentsHandedOff([saved]);
    button.style.color = "red";
    const running = [{ transitionProperty: "color" }];
    button.getAnimations = () => running as unknown as Animation[];
    await reconcileComments(document, transport);
    expect(getComments()).toHaveLength(1);
    running.length = 0;
    await reconcileComments(document, transport);
    expect(getComments()).toEqual([]);
  });

  it("resolves a handed-off note whose target moved to another line of its file", async () => {
    const list = document.createElement("ul");
    list.dataset.cid = "App";
    list.dataset.src = "src/App.tsx:307:12";
    list.dataset.cprops = 'className="bullets"';
    list.innerHTML = "<li>One</li>";
    document.body.append(list);
    const saved = { ...comment(list), handedOff: true };
    saveComment(saved);

    list.dataset.src = "src/App.tsx:312:12";
    list.innerHTML = "<li>One</li><li>Two</li>";
    await reconcileComments(document, transport);

    expect(getComments()).toEqual([]);
  });

  it("keeps a moved note when its authored evidence matches several lines", async () => {
    const button = target();
    const saved = { ...comment(button), handedOff: true };
    saveComment(saved);

    button.dataset.src = "src/App.tsx:14:3";
    button.textContent = "Publish";
    const twin = target("Publish");
    twin.dataset.src = "src/App.tsx:20:3";

    expect(resolveCommentElement(document, saved.target)).toBeNull();
    await reconcileComments(document, transport);
    expect(getComments()).toHaveLength(1);
  });

  it("keeps an unsent note when the page changes", async () => {
    const button = target();
    const saved = comment(button);
    saveComment(saved);
    button.textContent = "Publish";
    await reconcileComments(document, transport);
    expect(getComments()).toEqual([saved]);
  });

  it("keeps a handed-off note if only renderer identity or cursor changes", async () => {
    const button = target();
    const saved = comment(button);
    saveComment(saved);
    markCommentsHandedOff([saved]);
    button.dataset.rendererId = "r9";
    button.style.cursor = "ew-resize";
    await reconcileComments(document, transport);
    expect(getComments()).toHaveLength(1);
  });

  it("keeps missing, ambiguous, and differently sized targets", async () => {
    const button = target();
    const saved = comment(button);
    saveComment(saved);
    markCommentsHandedOff([saved]);
    target();
    expect(resolveCommentElement(document, saved.target)).toBeNull();
    await reconcileComments(document, transport);
    expect(getComments()).toHaveLength(1);
    document.body.innerHTML = "";
    await reconcileComments(document, transport);
    expect(getComments()).toHaveLength(1);
    const replacement = target("Publish");
    saveComment({ ...saved, viewport: "different viewport", handedOff: true });
    await reconcileComments(document, transport);
    expect(replacement.textContent).toBe("Publish");
    expect(getComments()).toHaveLength(1);
  });

  it("places a note on the saved one of several identical mapped elements without resolving it", async () => {
    const bars = Array.from({ length: 3 }, () => {
      const bar = document.createElement("div");
      bar.dataset.cid = "Spark";
      bar.dataset.src = "src/StatCards.tsx:16:9";
      document.body.append(bar);
      return bar;
    });
    const saved = { ...comment(bars[1]!), handedOff: true };
    saveComment(saved);

    expect(resolveCommentElement(document, saved.target)).toBeNull();
    expect(placeCommentElement(document, saved.target)).toBe(bars[1]);
    bars[1]!.style.height = "40%";
    await reconcileComments(document, transport);
    expect(getComments()).toHaveLength(1);
  });

  it("does not place a note on an occurrence whose evidence changed", () => {
    const saved = comment(target());
    document.body.firstElementChild!.textContent = "Publish";
    target();
    target();
    expect(placeCommentElement(document, saved.target)).toBeNull();
  });

  it("does not arm a newer note when an earlier handoff finishes", () => {
    const saved = comment(target());
    saveComment({ ...saved, note: "A newer request" });
    markCommentsHandedOff([saved]);
    expect(getComments()[0]?.handedOff).toBe(false);
  });
  it("keeps rehydrated notes when an older reconciliation finishes after takeover", async () => {
    const button = target();
    const saved = comment(button);
    saveComment(saved);
    markCommentsHandedOff([saved]);
    button.textContent = "Publish";
    let startRead!: () => void;
    let finishRead!: (revision: number) => void;
    const started = new Promise<void>((resolve) => { startRead = resolve; });
    const pending = new Promise<number>((resolve) => { finishRead = resolve; });
    vi.mocked(transport.projectDraftToDocument).mockImplementationOnce(() => {
      startRead();
      return pending;
    });
    const checking = reconcileComments(document, transport);
    await started;
    const latest = { ...saved, baseline: "new-owner-baseline", handedOff: true };
    const key = Object.keys(localStorage).find((key) => key.endsWith(":comments:v1"))!;
    localStorage.setItem(key, JSON.stringify([latest]));
    loadComments();
    finishRead(1);
    await checking;

    expect(getComments()).toEqual([latest]);
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual([latest]);
  });

});
