// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { ElementChangeRecord } from "../changes/types.ts";
import type { StructuralDelete } from "../changes/structuralTypes.ts";
import { changeKey } from "../changes/model.ts";
import { createTimeline } from "../workspace/timeline.ts";
import { createDraftStore, type DraftProjectionEvent, type DraftStore, type DraftStoreSeams } from "./draftStore.ts";
import type { ShownCode } from "../runtime/codeVersions.ts";
import { pageIdentityScope } from "../runtime/staticHtmlRuntimeIdentity.ts";
import { applicationTarget, htmlTarget, targetKey } from "./model.ts";

const OTHER_DRAFT = targetKey(htmlTarget("00000000-0000-4000-8000-000000000001"));

function styleChange(property: string, rawValue: string): ElementChangeRecord {
  return {
    cid: "Button",
    file: "src/Button.tsx",
    line: 1,
    selector: '[data-cid="Button"]',
    property,
    oldToken: null,
    newToken: null,
    oldRawValue: "initial",
    rawValue,
    source: { file: "src/Button.tsx", line: 1, component: "Button" },
  };
}

const structuralDelete: StructuralDelete = {
  id: "delete-button",
  kind: "delete",
  target: {
    sourceSite: { cid: "Button", src: "src/Button.tsx:1:1" },
    locator: { kind: "evidence", occurrence: 0, props: null, text: "Save" },
  },
};

function setup(storage = new Map<string, string>(), onProject?: DraftStoreSeams["onProjectionEvent"]) {
  const lease = { writable: true };
  const timeline = createTimeline();
  const projections: DraftProjectionEvent["kind"][] = [];
  const pages = new Map<string, string>();
  const reveals: Array<[string, string | undefined]> = [];
  const store = createDraftStore({
    canWrite: () => lease.writable,
    timeline,
    storage: {
      read: (key) => storage.get(key) ?? null,
      write: (key, value) => { storage.set(key, value); },
      remove: (key) => { storage.delete(key); },
    },
    pageOf: (cardId) => pages.get(cardId) ?? null,
    revealDraft: (draftId, cardId) => { reveals.push([draftId, cardId]); },
    onProjectionEvent: (event) => {
      projections.push(event.kind);
      onProject?.(event);
    },
  });
  return { store, storage, lease, timeline, projections, reveals, pages };
}

describe("draft history", () => {
  it("keeps separate drags and unrelated edits as separate undo steps", () => {
    const { store, timeline } = setup();
    const firstDrag = timeline.createGroup();
    firstDrag(() => store.commitChanges([styleChange("padding", "8px")]));
    firstDrag(() => store.commitChanges([styleChange("padding", "16px")]));
    store.commitChanges([styleChange("color", "red")]);
    const secondDrag = timeline.createGroup();
    secondDrag(() => store.commitChanges([styleChange("padding", "20px")]));
    secondDrag(() => store.commitChanges([styleChange("padding", "24px")]));

    expect(store.undo()).toBe(true);
    expect(store.getActive().changes).toMatchObject([
      { property: "padding", rawValue: "16px" },
      { property: "color", rawValue: "red" },
    ]);
    expect(store.undo()).toBe(true);
    expect(store.getActive().changes).toMatchObject([{ property: "padding", rawValue: "16px" }]);
    expect(store.undo()).toBe(true);
    expect(store.getActive().changes).toEqual([]);
    expect(store.undo()).toBe(false);
  });

  it("does not group an unrelated edit made between gesture updates", () => {
    const { store, timeline } = setup();
    const drag = timeline.createGroup();
    drag(() => store.commitChanges([styleChange("padding", "8px")]));
    store.commitChanges([styleChange("color", "red")]);
    drag(() => store.commitChanges([styleChange("padding", "16px")]));

    expect(store.undo()).toBe(true);
    expect(store.getActive().changes).toMatchObject([
      { property: "padding", rawValue: "8px" },
      { property: "color", rawValue: "red" },
    ]);
  });

  it("undoes mixed intent in commit order", () => {
    const { store } = setup();
    store.commitChanges([styleChange("color", "red")]);
    store.commitStructuralChange(structuralDelete);
    store.commitChanges([styleChange("background", "blue")]);

    expect(store.undo()).toBe(true);
    expect(store.getActive()).toMatchObject({
      changes: [{ property: "color" }],
      structuralChanges: [structuralDelete],
    });
    expect(store.undo()).toBe(true);
    expect(store.getActive().structuralChanges).toEqual([]);
    expect(store.redo()).toBe(true);
    expect(store.getActive().structuralChanges).toEqual([structuralDelete]);
  });

  it("reconciles only verified records and no undo step restores them", () => {
    const { store } = setup();
    const verified = styleChange("background", "blue");
    store.commitChanges([verified]);
    store.commitChanges([styleChange("color", "red")]);

    expect(store.reconcile(store.getActive().draftId, new Set([changeKey(verified)]), new Set())).toBe(1);
    expect(store.getActive().changes).toMatchObject([{ property: "color" }]);
    while (store.undo()) expect(store.getActive().changes).not.toContainEqual(verified);
    while (store.redo()) expect(store.getActive().changes).not.toContainEqual(verified);
  });
});

describe("draft snapshots", () => {
  it("reports revision, history, and commit results", () => {
    const { store } = setup();
    expect(store.getActive()).toEqual({
      draftId: targetKey(applicationTarget()),
      revision: 0,
      changes: [],
      structuralChanges: [],
      canUndo: false,
      canRedo: false,
    });

    const change = styleChange("color", "red");
    expect(store.commitChanges([])).toBe("unchanged");
    expect(store.commitChanges([change])).toBe("applied");
    expect(store.commitChanges([change])).toBe("unchanged");
    expect(store.getActive()).toMatchObject({ revision: 1, changes: [change], canUndo: true, canRedo: false });

    expect(store.undo()).toBe(true);
    expect(store.getActive()).toMatchObject({ revision: 2, changes: [], canUndo: false, canRedo: true });
    expect(store.redo()).toBe(true);
    expect(store.getActive()).toMatchObject({ revision: 3, changes: [change], canUndo: true, canRedo: false });
  });

  it("does not expose mutable canonical records", () => {
    const { store } = setup();
    store.commitChanges([styleChange("color", "red")]);
    const current = store.getActive();
    const change = current.changes[0] as ElementChangeRecord;

    expect(Object.isFrozen(current)).toBe(true);
    expect(Object.isFrozen(current.changes)).toBe(true);
    expect(() => { change.source.file = "src/Other.tsx"; }).toThrow();
    expect(store.getActive().changes[0]).toMatchObject({ source: { file: "src/Button.tsx" } });
  });

  it("rejects a duplicate structural id without publishing or adding history", () => {
    const { store } = setup();
    let notifications = 0;
    store.subscribeActive(() => { notifications += 1; });

    expect(store.commitStructuralChange(structuralDelete)).toBe(true);
    expect(store.commitStructuralChange({
      ...structuralDelete,
      target: { ...structuralDelete.target, locator: { ...structuralDelete.target.locator, text: "Other" } },
    })).toBe(false);

    expect(store.getActive()).toMatchObject({ revision: 1, structuralChanges: [structuralDelete] });
    expect(notifications).toBe(1);
    expect(store.undo()).toBe(true);
    expect(store.undo()).toBe(false);
  });
});

describe("write gating", () => {
  it("reports blocked, not unchanged, without the write lease", () => {
    const { store, lease } = setup();
    lease.writable = false;

    expect(store.commitChanges([styleChange("color", "red")])).toBe("blocked");
    expect(store.getActive()).toMatchObject({ revision: 0, changes: [] });
  });

  it("refuses edits and history replay for a locked draft until released", () => {
    const { store } = setup();
    store.commitChanges([styleChange("color", "red")]);
    const release = store.lock(store.getActive().draftId);

    expect(store.commitChanges([styleChange("color", "blue")])).toBe("blocked");
    expect(store.undo()).toBe(false);
    expect(() => store.lock(store.getActive().draftId)).toThrow();

    release();
    expect(store.commitChanges([styleChange("color", "blue")])).toBe("applied");
  });
});

describe("draft projection", () => {
  it("projects after subscribers observe the new snapshot", () => {
    const order: string[] = [];
    const { store } = setup(undefined, () => { order.push(`project:${store.getActive().revision}`); });
    store.subscribeActive(() => { order.push(`notify:${store.getActive().revision}`); });

    store.commitChanges([styleChange("color", "red")]);

    expect(order).toEqual(["notify:1", "project:1"]);
  });

  it("describes each operation with its projection event", () => {
    const { store, projections } = setup();
    const change = styleChange("color", "red");

    store.commitChanges([change]);
    store.reconcile(store.getActive().draftId, new Set([changeKey(change)]), new Set());
    store.activate(OTHER_DRAFT);
    store.clearActive();
    store.load("project");
    store.discardAll();

    expect(projections).toEqual(["edit", "reconcile", "switch", "reset", "switch", "reset"]);
  });

  it("projects an undo that returns to another draft once, as a switch", () => {
    const { store, projections } = setup();
    store.activate(OTHER_DRAFT);
    store.commitChanges([styleChange("color", "red")]);
    store.activate(targetKey(applicationTarget()));
    projections.length = 0;

    expect(store.undo()).toBe(true);

    expect(store.getActive().draftId).toBe(OTHER_DRAFT);
    expect(projections).toEqual(["switch"]);
  });

  it("replays the frame that owned the draft when the edit was committed", () => {
    const { store, reveals } = setup();
    store.activate(OTHER_DRAFT, "card-7");
    store.commitChanges([styleChange("color", "red")]);
    store.activate(targetKey(applicationTarget()));
    reveals.length = 0;

    expect(store.undo()).toBe(true);

    expect(reveals).toContainEqual([OTHER_DRAFT, "card-7"]);
  });

  it("does not project a draft that is not active", () => {
    const { store, projections } = setup();
    store.activate(OTHER_DRAFT);
    store.commitChanges([styleChange("color", "red")]);
    store.activate(targetKey(applicationTarget()));
    projections.length = 0;

    store.clear(OTHER_DRAFT);

    expect(store.get(OTHER_DRAFT).changes).toEqual([]);
    expect(projections).toEqual([]);
  });
});

describe("draft persistence", () => {
  it("restores stored drafts for the same project", () => {
    const storage = new Map<string, string>();
    const writer = setup(storage).store;
    writer.load("project");
    writer.commitChanges([styleChange("color", "red")]);
    writer.commitStructuralChange(structuralDelete);
    writer.persist();

    const reader = setup(storage).store;
    reader.load("project");

    expect(reader.getActive()).toMatchObject({
      revision: 2,
      changes: [{ property: "color", rawValue: "red" }],
      structuralChanges: [structuralDelete],
      canUndo: false,
    });
  });

  it("ignores drafts stored for another project", () => {
    const storage = new Map<string, string>();
    const writer = setup(storage).store;
    writer.load("project");
    writer.commitChanges([styleChange("color", "red")]);
    writer.persist();

    const reader = setup(storage).store;
    reader.load("other-project");

    expect(reader.getActive().changes).toEqual([]);
  });

  it("does not write storage without the write lease", () => {
    const { store, storage, lease } = setup();
    store.load("project");
    store.commitChanges([styleChange("color", "red")]);
    lease.writable = false;

    store.persist();

    expect(storage.size).toBe(0);
  });

  it("publishes one complete snapshot when loading", () => {
    const storage = new Map<string, string>();
    const writer = setup(storage).store;
    writer.load("project");
    writer.commitChanges([styleChange("color", "red")]);
    writer.commitStructuralChange(structuralDelete);
    writer.persist();
    const reader = setup(storage).store;
    const observed: Array<[number, number]> = [];
    reader.subscribeActive(() => {
      const { changes, structuralChanges } = reader.getActive();
      observed.push([changes.length, structuralChanges.length]);
    });

    reader.load("project");

    expect(observed).toEqual([[1, 1]]);
  });
});

describe("edits and the code they are about", () => {
  const FILE = "src/Button.tsx";
  const V1 = ["export function Button() {", "  return <button>Save</button>;", "}"];
  const V2 = ["import x from 'x';", ...V1];
  const V3 = ["// Copyright", ...V2];
  const GONE = [V2[0]!, V1[0]!, "  return null;", "}"];
  const at = (line: number): ElementChangeRecord =>
    ({ ...styleChange("color", "red"), line, column: 11, selector: `[data-cid="Button"][data-src="${FILE}:${line}:11"]` });
  const lines = (store: DraftStore): number[] => store.getActive().changes.map((change) => (change as ElementChangeRecord).line);
  const shows = (text: string[], since: number, before?: string[], seen: [string, string][] = []): ShownCode =>
    ({ path: FILE, version: { text, since }, ...(before ? { replaced: { text: before, seen } } : {}) });
  const take = (store: DraftStore, shown: ShownCode): void => {
    const moves = store.takeCode([shown]);
    if (moves) store.relocate(moves);
  };

  it("follow a change once, however many pages report it", () => {
    const { store } = setup();
    store.commitChanges([at(2)]);
    take(store, shows(V1, 10));
    take(store, shows(V2, 20, V1));
    expect(lines(store)).toEqual([3]);
    // Another page got there a moment later, and one that was asleep still reports the version before.
    take(store, shows([...V2], 25, V1));
    take(store, shows([...V1], 12));
    expect(lines(store)).toEqual([3]);
    take(store, shows(V3, 30, V2));
    expect(lines(store)).toEqual([4]);
  });

  it("follow a page that skipped a version, without believing what its elements say about the one it had", () => {
    const { store } = setup();
    store.commitChanges([at(3)]);
    take(store, shows(V2, 20));
    take(store, shows(V3, 30, V1, [[`${FILE}:3:11`, `${FILE}:9:9`]]));
    expect(lines(store)).toEqual([4]);
  });

  it("believe the elements about a line that was rewritten", () => {
    const { store } = setup();
    store.commitChanges([at(2)]);
    take(store, shows(V1, 10));
    const split = [V1[0]!, "  return <><button>Old</button>", "    <button>New</button></>;", "}"];
    take(store, shows(split, 20, V1, [[`${FILE}:2:11`, `${FILE}:3:6`]]));
    expect(lines(store)).toEqual([3]);
  });

  it("keep an edit off other elements while its own is gone, and bring it back with the element", () => {
    const { store } = setup();
    store.commitChanges([at(2)]);
    take(store, shows(V1, 10));
    take(store, shows(GONE, 20, V1));
    expect(lines(store)).toEqual([0]);
    take(store, shows(["// still busy", ...GONE], 30, GONE));
    expect(lines(store)).toEqual([0]);
    take(store, shows(V3, 40));
    expect(lines(store)).toEqual([4]);
  });

  it("are saved together with that code, and only the code they need", () => {
    const { store, storage } = setup();
    store.load("project");
    store.commitChanges([at(2)]);
    take(store, shows(V1, 10));
    take(store, { path: "src/Other.tsx", version: { text: ["x"], since: 10 } });
    store.persist();

    const later = setup(storage);
    later.store.load("project");
    expect([...later.store.getCode()]).toEqual([[FILE, { text: V1, since: 10 }]]);
    take(later.store, shows(V2, 5_000));
    expect(lines(later.store)).toEqual([3]);
  });

  it("load without the code when an older version saved them, or when it does not read", () => {
    const { store, storage } = setup();
    store.load("project");
    store.commitChanges([at(2)]);
    store.persist();
    const [key, saved] = [...storage][0]!;
    for (const code of [undefined, "?", [[FILE, { text: "x", since: 1 }]]]) {
      storage.set(key, JSON.stringify({ ...JSON.parse(saved), code }));
      const later = setup(storage);
      later.store.load("project");
      expect(lines(later.store)).toEqual([2]);
      expect(later.store.getCode().size).toBe(0);
    }
  });
});

describe("one list for the live app", () => {
  const LIVE = targetKey(applicationTarget());
  const KEY = "nudge-ui-drafts:project:v2";
  const at = (line: number, property = "color"): ElementChangeRecord => ({
    ...styleChange(property, "red"), line, column: 3, selector: `[data-cid="Button"][data-src="src/Button.tsx:${line}:3"]`,
    source: { file: "src/Button.tsx", line, component: "Button" },
  });
  const stored = (route: string, contents: object, revision = 1) =>
    ({ target: { kind: "application", route }, revision, contents: { changes: [], structuralChanges: [], ...contents } });
  const load = (...drafts: object[]) => {
    const harness = setup(new Map([[KEY, JSON.stringify({ schemaVersion: 2, projectId: "project", drafts })]]));
    harness.store.load("project");
    return harness;
  };

  it("stamps each edit with the page it was made on, and not the iterations", () => {
    const { store, pages } = setup();
    pages.set("card-a", "http://localhost/a").set("card-b", "http://localhost/b");
    store.activate(LIVE, "card-a");
    store.commitChanges([styleChange("color", "red")]);
    store.activate(LIVE, "card-b");
    store.commitStructuralChange(structuralDelete);
    expect(store.getActive()).toMatchObject({
      changes: [{ page: "http://localhost/a" }], structuralChanges: [{ page: "http://localhost/b" }],
    });
    store.activate(OTHER_DRAFT, "card-a");
    store.commitChanges([styleChange("color", "red")]);
    expect(store.getActive().changes[0]).not.toHaveProperty("page");
  });

  it("follows a moved element in the draft and in its undo steps", () => {
    const { store } = setup();
    store.commitChanges([at(4)]);
    store.commitChanges([at(4, "gap")]);
    store.activate(OTHER_DRAFT);
    store.commitChanges([at(4)]);
    store.activate(LIVE);
    store.relocate(new Map([["src/Button.tsx:4:3", "src/Button.tsx:5:3"]]));

    expect(store.get(OTHER_DRAFT).changes).toEqual([at(4)]);
    store.undo();
    store.activate(LIVE);
    expect(store.getActive().changes).toEqual([at(5), at(5, "gap")]);
    expect(store.undo()).toBe(true);
    expect(store.getActive().changes).toEqual([at(5)]);
    expect(store.redo()).toBe(true);
    expect(store.getActive().changes).toEqual([at(5), at(5, "gap")]);
  });

  it("folds the drafts that used to be stored per page into one", () => {
    const { store } = load(
      stored("http://localhost/a", { changes: [styleChange("color", "red"), styleChange("gap", "4px")] }, 3),
      stored("http://localhost/b", { changes: [styleChange("color", "blue")], structuralChanges: [structuralDelete] }),
      { target: htmlTarget("00000000-0000-4000-8000-000000000001"), revision: 1, contents: { changes: [styleChange("color", "green")], structuralChanges: [] } },
    );
    expect(store.get(LIVE)).toMatchObject({
      revision: 3,
      changes: [
        { property: "gap", rawValue: "4px", page: "http://localhost/a" },
        { property: "color", rawValue: "blue", page: "http://localhost/b" },
      ],
      structuralChanges: [{ id: "delete-button", page: "http://localhost/b" }],
    });
    expect(store.get(OTHER_DRAFT).changes).toMatchObject([{ rawValue: "green" }]);

    store.persist();
    const reloaded = store.get(LIVE);
    store.load("project");
    expect(store.get(LIVE).changes).toEqual(reloaded.changes);
  });

  it("gives edits to one instance from two pages the same instance id", () => {
    const instance = (id: string, property: string): ElementChangeRecord => ({
      ...styleChange(property, "red"), scope: "rendered-instance", instanceOverride: { id, target: structuralDelete.target },
    });
    const { store } = load(
      stored("http://localhost/a", { changes: [instance("one", "color")] }),
      stored("http://localhost/b", { changes: [instance("two", "gap")] }),
    );
    expect(store.get(LIVE).changes).toMatchObject([{ instanceOverride: { id: "one" } }, { property: "gap", instanceOverride: { id: "one" } }]);
  });

  it("keeps the numbered elements of two static pages apart when folding them", () => {
    const numbered = (value: string): ElementChangeRecord => ({
      ...styleChange("color", value), cid: "nudge-ui-runtime-5", selector: '[data-cid="nudge-ui-runtime-5"][data-src="nudge-ui:unknown:5"]',
    });
    const { store } = load(
      stored("http://localhost/a.html", { changes: [numbered("red")] }),
      stored("http://localhost/b.html", { changes: [numbered("blue")] }),
    );
    const { changes } = store.get(LIVE);
    expect(changes).toMatchObject([{ rawValue: "red" }, { rawValue: "blue" }]);
    expect((changes[0] as ElementChangeRecord).cid).toBe(`nudge-ui-runtime-${pageIdentityScope("http://localhost/a.html")}5`);
  });
});
