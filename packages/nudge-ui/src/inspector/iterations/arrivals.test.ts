// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HtmlArtifactMetadata } from "../../transport/artifacts.ts";
import { addCanvasArtifact, clearMissingCard, isFileMissing, findCardByArtifactId, getCanvasCards, hydrateCanvasStore, removeCanvasCard } from "../canvas/canvasStore.ts";

const listed = vi.hoisted(() => ({ artifacts: [] as HtmlArtifactMetadata[], createdHere: new Set<string>() }));
vi.mock("./client.ts", () => ({
  listHtmlArtifacts: () => Promise.resolve(listed.artifacts),
  MAX_LISTED_ARTIFACTS: 100,
  wasCreatedInThisTab: (id: string) => listed.createdHere.has(id),
}));
const toasts = vi.hoisted(() => [] as string[]);
vi.mock("../ui/Toast.tsx", () => ({ showToast: ({ title }: { title: string }) => { toasts.push(title); return "toast"; } }));

const { checkForArrivedArtifacts, getKnownArtifactIds, hydrateKnownArtifactIds, resetArtifactArrivals } = await import("./arrivals.ts");

function artifact(id: string, capturedAt = 1): HtmlArtifactMetadata {
  return { id, sourceUrl: "/pricing", title: id, capturedAt, viewport: { width: 800, height: 600 } };
}

const placed = (): string[] => getCanvasCards().flatMap((card) => card.content.kind === "iteration" ? [card.content.artifactId] : []);

beforeEach(() => {
  resetArtifactArrivals();
  hydrateCanvasStore([], { x: 0, y: 0, zoom: 1 });
  listed.artifacts = [];
  listed.createdHere.clear();
  toasts.length = 0;
});

describe("artifact arrivals", () => {
  it("takes what a session without a saved set first lists as already seen", async () => {
    listed.artifacts = [artifact("old-design-00000001")];
    await checkForArrivedArtifacts();
    expect(placed()).toEqual([]);
    expect(getKnownArtifactIds()).toEqual(["old-design-00000001"]);
  });

  it("places new artifacts oldest first and announces them once", async () => {
    hydrateKnownArtifactIds([]);
    listed.artifacts = [artifact("second-00000002", 20), artifact("first-00000001", 10)];
    await checkForArrivedArtifacts();
    expect(placed()).toEqual(["first-00000001", "second-00000002"]);
    expect(toasts).toEqual(["Added 2 designs"]);

    await checkForArrivedArtifacts();
    expect(placed()).toHaveLength(2);
    expect(toasts).toHaveLength(1);
  });

  it("leaves a removed frame off the Canvas while its artifact is still on disk", async () => {
    hydrateKnownArtifactIds([]);
    listed.artifacts = [artifact("removed-00000001")];
    await checkForArrivedArtifacts();
    removeCanvasCard(findCardByArtifactId("removed-00000001")!.id);
    expect(getCanvasCards()).toEqual([]);
    await checkForArrivedArtifacts();
    expect(placed()).toEqual([]);
  });

  it("skips artifacts this tab created or already shows, and forgets deleted ones", async () => {
    hydrateKnownArtifactIds(["deleted-00000001"]);
    listed.createdHere.add("unlinked-00000002");
    addCanvasArtifact(artifact("shown-00000003"));
    listed.artifacts = [artifact("unlinked-00000002"), artifact("shown-00000003")];
    await checkForArrivedArtifacts();
    expect(placed()).toEqual(["shown-00000003"]);
    expect(toasts).toEqual([]);
    expect(getKnownArtifactIds()).toEqual(["unlinked-00000002", "shown-00000003"]);
  });

  it("says that the file of a design is gone once two listings did not have it, until it is back", async () => {
    hydrateKnownArtifactIds([]);
    listed.artifacts = [artifact("branch-00000001")];
    await checkForArrivedArtifacts();
    listed.artifacts = [];
    await checkForArrivedArtifacts();
    const design = findCardByArtifactId("branch-00000001")!;
    expect(isFileMissing(design), "Its files may just be being written").toBe(false);
    await checkForArrivedArtifacts();
    expect(isFileMissing(design)).toBe(true);
    listed.artifacts = [artifact("branch-00000001")];
    await checkForArrivedArtifacts();
    expect(isFileMissing(design)).toBe(false);
    expect(placed()).toEqual(["branch-00000001"]);
    expect(toasts).toHaveLength(1);
  });

  it("clears a design whose file is gone together with its page, and places it again when the file is back", async () => {
    hydrateKnownArtifactIds([]);
    const design = addCanvasArtifact(artifact("gone-00000001"));
    await checkForArrivedArtifacts();
    expect(isFileMissing(design), "It was not there when the editor opened").toBe(true);
    clearMissingCard(design.id);
    expect(getCanvasCards()).toEqual([]);
    listed.artifacts = [artifact("gone-00000001")];
    await checkForArrivedArtifacts();
    expect(placed()).toEqual(["gone-00000001"]);
  });

  it("keeps designs that a full listing may have left out", async () => {
    hydrateKnownArtifactIds([]);
    addCanvasArtifact(artifact("shown-00000003"));
    for (let index = 0; index < 100; index += 1) {
      listed.artifacts.push(artifact(`other-${index}`));
      listed.createdHere.add(`other-${index}`);
    }
    await checkForArrivedArtifacts();
    await checkForArrivedArtifacts();
    expect(isFileMissing(findCardByArtifactId("shown-00000003")!)).toBe(false);
  });
});
