// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getComments, markCommentsHandedOff, removeComment, saveComment } from "../comments/store.ts";
import { recordFlowSnapshot, markFlowStateReplaying } from "../flows/flowsStore.ts";
import { focusCard, getCanvasCards, hydrateCanvasStore, openPage, setBoardViewportProvider, type CanvasCard } from "./canvasStore.ts";
import {
  getFrameActivity,
  isPagePaused,
  subscribeFrameActivity,
  wakePage,
  watchPageUse,
} from "./frameActivity.ts";
import type { FrameContent } from "./frameContent.ts";
import { registerCardFrame, unregisterCardFrame } from "./projection.ts";
import { placeBoardCamera, setAppToolActive, setCanvasPresentation } from "./viewStore.ts";

vi.mock("./pagePictures.ts", () => ({ takePagePicture: async () => ({ html: "<p>Page</p>", scrolled: [] }) }));

const pages = new Map<string, HTMLIFrameElement>();
let stop: () => void = () => undefined;

function page(path: string): FrameContent {
  return { kind: "route", url: `${window.location.origin}${path}` };
}

function flowState(stateId: string): FrameContent {
  const binding = { flowId: "sign-up", stateId, flowTitle: "Sign up", label: stateId, route: "/sign-up", scenario: {}, steps: [] };
  return { kind: "route", url: `${window.location.origin}/sign-up`, flowState: binding } as unknown as FrameContent;
}

function capture(stateId: string): void {
  recordFlowSnapshot({ flowId: "sign-up", stateId, capturedAt: 1 } as unknown as Parameters<typeof recordFlowSnapshot>[0]);
}

/** Cards in a row, each a little wider than the view, so that the view holds one and the next one is near. */
function openCanvas(contents: readonly FrameContent[], active = "card-1"): void {
  const cards: CanvasCard[] = contents.map((content, index) => (
    { id: `card-${index + 1}`, content, title: null, x: index * 1_200, y: 0, width: 900, height: 700 }
  ));
  hydrateCanvasStore(cards, { x: 0, y: 0, zoom: 1 }, active, "canvas");
  stop = subscribeFrameActivity(() => undefined);
}

function activity(): string {
  return getCanvasCards().map((card) => getFrameActivity(card.id)).join(" ");
}

function lookAt(card: number): void {
  placeBoardCamera({ x: (1 - card) * 1_200, y: 0, zoom: 1 });
}

/** The page of a card has loaded and answers. */
function answer(card: number): Document {
  const iframe = document.createElement("iframe");
  document.body.append(iframe);
  pages.set(`card-${card}`, iframe);
  registerCardFrame(`card-${card}`, iframe);
  return iframe.contentDocument!;
}

/** Goes past the first pages, and gives each the time to load. */
async function visitAll(count: number): Promise<void> {
  for (let card = 1; card <= count; card += 1) {
    lookAt(card);
    await vi.advanceTimersByTimeAsync(200);
    for (const { id } of getCanvasCards()) {
      if (getFrameActivity(id) === "running" && !pages.has(id)) answer(Number(id.slice("card-".length)));
    }
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  setBoardViewportProvider(() => ({ width: 1_000, height: 800 }));
});

afterEach(async () => {
  await vi.advanceTimersByTimeAsync(1_000);
  stop();
  for (const [id, iframe] of pages) {
    unregisterCardFrame(id);
    iframe.remove();
  }
  pages.clear();
  for (const comment of getComments()) removeComment(comment.id);
  setAppToolActive(false);
  hydrateCanvasStore([], { x: 0, y: 0, zoom: 1 });
  setBoardViewportProvider(null);
  vi.useRealTimers();
});

describe("loading", () => {
  it("starts with the page that is worked on, then takes those near the view, and leaves the others", async () => {
    openCanvas([page("/1"), page("/2"), page("/3"), page("/4")], "card-3");
    await vi.advanceTimersByTimeAsync(200);
    expect(activity()).toBe("waiting waiting running away");
    answer(3);
    expect(activity()).toBe("running running running away");
  });

  it("loads two pages at a time, and does not wait for a slow one for ever", async () => {
    openCanvas([page("/1"), page("/2"), page("/3"), page("/4"), page("/5")]);
    placeBoardCamera({ x: 0, y: 0, zoom: 0.1 });
    answer(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(activity()).toBe("running running running waiting waiting");
    answer(2);
    expect(activity()).toBe("running running running running waiting");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(activity()).toBe("running running running running running");
  });

  it("loads nothing while the board moves", async () => {
    openCanvas([page("/1"), page("/2"), page("/3"), page("/4"), page("/5")]);
    answer(1);
    for (let card = 2; card <= 5; card += 1) {
      lookAt(card);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(activity()).toBe("running running away waiting waiting");
    await vi.advanceTimersByTimeAsync(100);
    expect(activity()).toBe("running running away waiting running");
  });

  it("loads only the page in front while that fills the view", async () => {
    openCanvas([page("/1"), page("/2")]);
    setCanvasPresentation("focus");
    answer(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(activity()).toBe("running away");
    setCanvasPresentation("canvas");
    expect(activity()).toBe("running running");
  });

  it("loads a flow state once it is captured, and only near the view", async () => {
    openCanvas([flowState("start"), flowState("middle"), flowState("late"), flowState("end"), page("/1")]);
    await vi.advanceTimersByTimeAsync(200);
    expect(activity(), "There is no page yet").toBe("waiting waiting away away away");
    for (const state of ["start", "middle", "late", "end"]) capture(state);
    expect(activity()).toBe("running waiting away away away");
    answer(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(activity()).toBe("running running away away away");
  });

  it("pauses the app while another page is open, and keeps it for the way back", async () => {
    openCanvas([page("/1"), ...Array.from({ length: 10 }, (_, index) => flowState(`${index}`))]);
    for (let index = 0; index < 10; index += 1) capture(`${index}`);
    focusCard("card-1");
    answer(1);
    await vi.advanceTimersByTimeAsync(5_000);
    openPage("flow:sign-up");
    setCanvasPresentation("canvas");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(getFrameActivity("card-1")).toBe("paused");
    for (let card = 2; card <= 11; card += 1) {
      lookAt(card);
      await vi.advanceTimersByTimeAsync(200);
      for (const { id } of getCanvasCards()) if (getFrameActivity(id) === "running" && !pages.has(id)) answer(Number(id.slice(5)));
    }
    await vi.advanceTimersByTimeAsync(120_000);
    expect(activity()).toContain("away");
    expect(getFrameActivity("card-1")).toBe("paused");
    openPage("app");
    expect(getFrameActivity("card-1")).toBe("running");
  });

  it("loads a page for a component sheet, which copies the theme of the app", async () => {
    const sheet = (name: string): FrameContent => ({ kind: "component", groupId: name, name, members: [name] });
    openCanvas([sheet("Button"), sheet("Card"), sheet("Input"), page("/1"), page("/2")]);
    answer(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(activity()).toBe("running running away running away");
  });

  it("loads one page of each route that an agent was asked to change", async () => {
    openCanvas([page("/1"), page("/2"), page("/3"), page("/far"), page("/far")]);
    answer(1);
    await vi.advanceTimersByTimeAsync(200);
    answer(2);
    expect(activity()).toBe("running running away away away");
    const comment = {
      id: "note", route: `${window.location.origin}/far`, tag: "button", note: "Make this bigger", baseline: "", viewport: "", handedOff: false,
      target: { sourceSite: { cid: "Save", src: "src/App.tsx:1:1" }, locator: { occurrence: 0, text: null, props: null } },
    } as unknown as Parameters<typeof saveComment>[0];
    saveComment(comment);
    expect(activity()).toBe("running running away away away");
    markCommentsHandedOff([comment]);
    expect(activity()).toBe("running running away running away");
  });
});

describe("pausing", () => {
  it("pauses a page that left the view a moment ago, and runs it again at once when it is back", async () => {
    openCanvas([page("/1"), page("/2"), page("/3"), page("/4")]);
    answer(1);
    await vi.advanceTimersByTimeAsync(200);
    const second = answer(2);
    lookAt(2);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(getFrameActivity("card-2")).toBe("running");

    lookAt(4);
    await vi.advanceTimersByTimeAsync(900);
    expect(isPagePaused(second)).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(isPagePaused(second)).toBe(true);
    expect(getFrameActivity("card-1"), "The page that is worked on goes on").toBe("running");

    lookAt(2);
    expect(isPagePaused(second)).toBe(false);
  });

  it("gives a page that has only just answered the time to draw itself", async () => {
    openCanvas([page("/1"), page("/2")]);
    answer(1);
    await vi.advanceTimersByTimeAsync(60_000);
    const second = answer(2);
    await vi.advanceTimersByTimeAsync(2_900);
    expect(isPagePaused(second)).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(isPagePaused(second)).toBe(true);
  });

  it("lets a paused page run for a few seconds when it has to be checked", async () => {
    openCanvas([page("/1"), page("/2")]);
    const first = answer(1);
    await vi.advanceTimersByTimeAsync(200);
    const second = answer(2);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(isPagePaused(second)).toBe(true);

    expect(wakePage(first)).toBe(false);
    expect(wakePage(second)).toBe(true);
    expect(isPagePaused(second)).toBe(false);
    expect(wakePage(second)).toBe(false);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(isPagePaused(second)).toBe(true);
  });

  it("does not pause a flow state while its steps run, which can wait for an animation", async () => {
    openCanvas([flowState("start"), flowState("done")]);
    capture("start");
    capture("done");
    answer(1);
    await vi.advanceTimersByTimeAsync(200);
    const second = answer(2);
    markFlowStateReplaying("sign-up/done", true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(isPagePaused(second)).toBe(false);
    markFlowStateReplaying("sign-up/done", false);
    expect(isPagePaused(second)).toBe(true);
  });
});

describe("putting pages away", () => {
  const tenPages = Array.from({ length: 10 }, (_, index) => page(`/${index + 1}`));

  it("keeps eight pages, and the ones that were seen last", async () => {
    openCanvas(tenPages);
    await visitAll(10);
    expect(activity()).not.toContain("away");
    await vi.advanceTimersByTimeAsync(50_000);
    expect(activity(), "Not before they were out of view for a minute").not.toContain("away");
    await vi.advanceTimersByTimeAsync(60_000);
    // The first one is the page that is worked on, and the last ones are near the view.
    expect(activity()).toBe("running away away paused paused paused paused paused paused running");
  });

  it("loads a page again when somebody comes back to it", async () => {
    openCanvas(tenPages);
    await visitAll(10);
    await vi.advanceTimersByTimeAsync(110_000);
    unregisterCardFrame("card-2");
    lookAt(2);
    await vi.advanceTimersByTimeAsync(200);
    expect(getFrameActivity("card-2")).toBe("running");
  });

  it("never puts away a page that somebody clicked or typed in", async () => {
    openCanvas(tenPages);
    await visitAll(10);
    const uses: ((event: Event) => void)[] = [];
    const second = pages.get("card-2")!.contentDocument!;
    const third = pages.get("card-3")!.contentDocument!;
    for (const doc of [second, third]) {
      vi.spyOn(doc, "addEventListener").mockImplementation((_type, listener) => { uses.push(listener as (event: Event) => void); });
      watchPageUse(doc);
    }
    // A click that selects an element in the editor is no use of the app.
    uses[2]!({ isTrusted: true } as Event);
    setAppToolActive(true);
    uses[0]!({ isTrusted: true } as Event);
    await vi.advanceTimersByTimeAsync(110_000);
    expect(activity()).toBe("running paused away away paused paused paused paused paused running");
  });
});
