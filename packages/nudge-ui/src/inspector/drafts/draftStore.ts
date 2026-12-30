import {
  deserializeChange,
  isSerializableChange,
  serializeChange,
  type SerializableChange,
} from "../changes/codecs.ts";
import { changeKey, isMainComponentEdit, mergeChange, sameEffectiveChanges, selectorForChange } from "../changes/model.ts";
import { isElementChange, type ChangeRecord } from "../changes/types.ts";
import type { StructuralChange } from "../changes/structuralTypes.ts";
import { isStructuralChange } from "../projection/structuralProjectionBoundary.ts";
import { sameText, type CodeChange, type CodeVersion, type ShownCode } from "../runtime/codeVersions.ts";
import type { HistoryCompanion, Timeline } from "../workspace/timeline.ts";
import {
  applicationTarget,
  isDraftTarget,
  pageOfOldTarget,
  targetFromKey,
  targetKey,
  type Draft,
  type DraftContents,
  type DraftSnapshot,
  type DraftTarget,
} from "./model.ts";
import { adoptComponentsDraft, adoptPageEdit, foldPageDrafts, isOldComponentsTarget, type OldComponentsTarget } from "./oldPageDrafts.ts";
import { filesIn, movesThrough, relocateContents, type LostPlace, type SourceMoves } from "./relocate.ts";

export interface DraftChangesSnapshot extends DraftContents {
  readonly draftId: string;
  readonly revision: number;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

/** A canonical write result. `blocked` means the lease or a save lock refused the write. */
export type CommitResult = "applied" | "unchanged" | "blocked";

export type DraftProjectionEvent =
  | { readonly kind: "edit" }
  | { readonly kind: "reconcile"; readonly structuralIds: ReadonlySet<string> }
  | { readonly kind: "switch" }
  /** The active draft was cleared; every earlier preview diagnostic is void. */
  | { readonly kind: "reset" };

export type DraftDiscardTarget =
  | { readonly kind: "selector"; readonly selector: string }
  | { readonly kind: "instance-override"; readonly id: string };

export interface DraftStorage {
  read(key: string): string | null;
  write(key: string, value: string): void;
  remove(key: string): void;
}

export interface DraftStoreSeams {
  canWrite(): boolean;
  readonly timeline: Timeline;
  readonly storage: DraftStorage;
  /** The live page a frame shows, or null for any other content. */
  pageOf(cardId: string): string | null;
  revealDraft(draftId: string, cardId?: string): void;
  onProjectionEvent(event: DraftProjectionEvent): void;
}

export interface DraftStore {
  getActive(): DraftChangesSnapshot;
  subscribeActive(listener: () => void): () => void;
  get(id: string): DraftChangesSnapshot;
  ids(): readonly string[];
  getDraft(id: string): Draft | null;
  getSnapshot(): DraftSnapshot;
  subscribe(listener: () => void): () => void;
  canEdit(id?: string): boolean;
  isLocked(id?: string): boolean;
  lock(id: string): () => void;
  activate(id: string, cardId?: string): void;
  /** Follows source positions that moved while edits were pending, in the drafts and in their undo steps. */
  relocate(moves: SourceMoves): void;
  /** Which version of each edited file the edits are about, as far as a page could tell. */
  getCode(): ReadonlyMap<string, CodeVersion>;
  /** Takes note of what a page shows. When that is newer than what the edits are about, says where they have to go. */
  takeCode(shown: readonly ShownCode[]): SourceMoves | null;

  commitChanges(incoming: readonly ChangeRecord[]): CommitResult;
  revertChange(change: ChangeRecord): boolean;
  discardChanges(target: DraftDiscardTarget): boolean;
  commitStructuralChange(change: StructuralChange): boolean;
  revertStructuralChange(changeId: string): boolean;
  commitContents(next: DraftContents): boolean;
  undo(): boolean;
  redo(): boolean;
  reconcile(id: string, verifiedKeys: ReadonlySet<string>, verifiedStructuralIds: ReadonlySet<string>): number;
  clear(id: string, expectedRevision?: number): boolean;
  clearActive(): boolean;
  discardActive(companion?: HistoryCompanion): boolean;
  forget(id: string): void;

  load(projectId: string, options?: { persistent?: boolean }): void;
  persist(): void;
  discardAll(): void;
  reset(): void;
}

interface DraftState {
  readonly id: string;
  revision: number;
  contents: DraftContents;
  activateCardId?: string;
}

interface PersistedDraft {
  readonly target: DraftTarget | OldComponentsTarget;
  readonly revision: number;
  readonly contents: { readonly changes: readonly SerializableChange[]; readonly structuralChanges: readonly StructuralChange[] };
}

interface PersistedDrafts {
  readonly schemaVersion: 2;
  readonly projectId: string;
  readonly drafts: readonly PersistedDraft[];
  /** Missing in what earlier versions of Nudge saved. */
  readonly code?: readonly (readonly [path: string, version: CodeVersion])[];
}

const EMPTY: DraftContents = { changes: [], structuralChanges: [] };
const PROJECTION_RANK = { edit: 1, reconcile: 2, switch: 3, reset: 4 } satisfies Record<DraftProjectionEvent["kind"], number>;

function cloneValue<T>(value: T, key?: string): T {
  if (key === "oldToken" || key === "newToken") return value;
  if (Array.isArray(value)) return value.map((item) => cloneValue(item)) as T;
  if (value !== null && typeof value === "object") {
    const clone: Record<string, unknown> = {};
    for (const [childKey, child] of Object.entries(value)) clone[childKey] = cloneValue(child, childKey);
    return clone as T;
  }
  return value;
}

function freezeValue<T>(value: T, key?: string): T {
  if (key === "oldToken" || key === "newToken") return value;
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const [childKey, child] of Object.entries(value)) freezeValue(child, childKey);
    Object.freeze(value);
  }
  return value;
}

function frozenContents(value: DraftContents): DraftContents {
  return freezeValue({
    changes: value.changes.map((change) => cloneValue(change)),
    structuralChanges: value.structuralChanges.map((change) => cloneValue(change)),
  });
}

function sameDraftContents(left: DraftContents, right: DraftContents): boolean {
  return sameEffectiveChanges([...left.changes], [...right.changes])
    && JSON.stringify(left.structuralChanges) === JSON.stringify(right.structuralChanges);
}

function mergeProjection(current: DraftProjectionEvent | null, next: DraftProjectionEvent): DraftProjectionEvent {
  return current && PROJECTION_RANK[current.kind] > PROJECTION_RANK[next.kind] ? current : next;
}

function storedKey(target: PersistedDraft["target"]): string {
  return isOldComponentsTarget(target) ? target.kind : pageOfOldTarget(target) ?? targetKey(target);
}

function isPersistedDrafts(value: unknown, projectId: string): value is PersistedDrafts {
  if (!value || typeof value !== "object") return false;
  const candidate = value as PersistedDrafts;
  if (candidate.schemaVersion !== 2 || candidate.projectId !== projectId || !Array.isArray(candidate.drafts)) return false;
  const targets = new Set<string>();
  for (const draft of candidate.drafts) {
    if (!draft || !(isDraftTarget(draft.target) || isOldComponentsTarget(draft.target)) || targets.has(storedKey(draft.target))
      || !Number.isSafeInteger(draft.revision) || draft.revision < 1
      || !draft.contents || !Array.isArray(draft.contents.changes) || !draft.contents.changes.every(isSerializableChange)
      || !Array.isArray(draft.contents.structuralChanges) || !draft.contents.structuralChanges.every(isStructuralChange)) return false;
    const textIds = draft.contents.changes
      .filter((change: SerializableChange) => change.kind === "text-content")
      .map((change: SerializableChange) => "id" in change ? change.id : "");
    if (new Set(textIds).size !== textIds.length) return false;
    targets.add(storedKey(draft.target));
  }
  return true;
}

function isCode(value: unknown): value is NonNullable<PersistedDrafts["code"]> {
  return Array.isArray(value) && value.every((entry: unknown) => {
    const [path, version] = (Array.isArray(entry) ? entry : []) as [unknown, Partial<CodeVersion>?];
    return typeof path === "string" && typeof version?.since === "number"
      && Array.isArray(version.text) && version.text.every((line: unknown) => typeof line === "string");
  });
}

export function createDraftStore(seams: DraftStoreSeams): DraftStore {
  const drafts = new Map<string, DraftState>();
  const code = new Map<string, CodeVersion>();
  const lost = new Map<string, LostPlace>();
  const locked = new Set<string>();
  const activeListeners = new Set<() => void>();
  const draftListeners = new Set<() => void>();
  let activeDraftId: string | null = null;
  let projectId = "";
  let persistent = true;
  let activeSnapshot: DraftChangesSnapshot | null = null;
  let draftsSnapshot: DraftSnapshot | null = null;
  let depth = 0;
  let activePending = false;
  let draftsPending = false;
  let pendingProjection: DraftProjectionEvent | null = null;

  const activeId = (): string => activeDraftId ??= targetKey(applicationTarget());
  const storageKey = (): string => `nudge-ui-drafts:${projectId}:v2`;

  function draftState(id = activeId()): DraftState {
    let draft = drafts.get(id);
    if (!draft) {
      draft = { id, revision: 0, contents: EMPTY };
      drafts.set(id, draft);
    }
    return draft;
  }

  function flush(): void {
    if (activePending) {
      activePending = false;
      for (const listener of activeListeners) listener();
    }
    if (draftsPending) {
      draftsPending = false;
      for (const listener of draftListeners) listener();
    }
    if (pendingProjection) {
      const event = pendingProjection;
      pendingProjection = null;
      seams.onProjectionEvent(event);
    }
  }

  function mutate<T>(operation: () => T): T {
    depth += 1;
    try {
      return operation();
    } finally {
      depth -= 1;
      if (depth === 0) flush();
    }
  }

  function activeChanged(): void {
    activeSnapshot = null;
    activePending = true;
    if (depth === 0) flush();
  }

  function contentsChanged(): void {
    draftsSnapshot = null;
    draftsPending = true;
    activeChanged();
  }

  function project(event: DraftProjectionEvent): void {
    pendingProjection = mergeProjection(pendingProjection, event);
  }

  function replaceContents(draft: DraftState, next: DraftContents): void {
    draft.contents = frozenContents(next);
    draft.revision += 1;
    contentsChanged();
  }

  function resetContents(): void {
    drafts.clear();
    code.clear();
    lost.clear();
    locked.clear();
    activeDraftId = null;
    seams.timeline.clear();
  }

  function canEdit(id = activeId()): boolean {
    return seams.canWrite() && !locked.has(id);
  }

  /**
   * Records keep their page until they are edited again, so only the ones this commit wrote take the current page. An
   * edit to a component shows on every page, so it has none.
   */
  function stampPage(draft: DraftState, next: DraftContents): DraftContents {
    const page = draft.id === targetKey(applicationTarget()) && draft.activateCardId ? seams.pageOf(draft.activateCardId) : null;
    if (page === null) return next;
    const kept = new Set<ChangeRecord | StructuralChange>([...draft.contents.changes, ...draft.contents.structuralChanges]);
    const stamp = <T extends ChangeRecord | StructuralChange>(record: T): T => kept.has(record) ? record : { ...record, page };
    return {
      changes: next.changes.map((change) => isMainComponentEdit(change) ? change : stamp(change)),
      structuralChanges: next.structuralChanges.map(stamp),
    };
  }

  function commitActive(next: DraftContents, event: DraftProjectionEvent = { kind: "edit" }, companion?: HistoryCompanion): boolean {
    if (!canEdit()) return false;
    return mutate(() => {
      const draft = draftState();
      const before = draft.contents;
      replaceContents(draft, stampPage(draft, next));
      seams.timeline.recordEdit({
        draftId: draft.id,
        focus: { draftId: draft.id, ...(draft.activateCardId ? { cardId: draft.activateCardId } : {}) },
        before,
        after: draft.contents,
        ...(companion ? { companion } : {}),
      }, companion ? () => false : sameDraftContents);
      project(event);
      return true;
    });
  }

  function relocate(moves: SourceMoves): void {
    mutate(() => {
      for (const draft of drafts.values()) {
        // An iteration is a saved copy of the page, so its elements keep the positions they were captured with.
        if (targetFromKey(draft.id)?.kind === "html") continue;
        seams.timeline.pruneDraftHistory(draft.id, (contents) => relocateContents(contents, moves), () => false);
        const next = relocateContents(draft.contents, moves);
        if (next === draft.contents) continue;
        replaceContents(draft, next);
        if (draft.id === activeId()) project({ kind: "edit" });
      }
    });
  }

  function takeCode(shown: readonly ShownCode[]): SourceMoves | null {
    const changes = new Map<string, CodeChange>();
    for (const { path, version, replaced } of shown) {
      const mine = code.get(path);
      if (mine && (mine.since >= version.since || sameText(mine.text, version.text))) continue;
      if (mine || !replaced) code.set(path, version);
      const before = mine?.text ?? replaced?.text;
      if (!before) continue;
      const seen = replaced && sameText(replaced.text, before) ? new Map(replaced.seen) : undefined;
      changes.set(path, { before, after: version.text, seen });
    }
    return changes.size > 0 ? movesThrough(changes, lost) : null;
  }

  function activate(id: string, cardId?: string): void {
    mutate(() => {
      draftState(id).activateCardId = cardId;
      if (activeId() === id) return;
      activeDraftId = id;
      activeChanged();
      project({ kind: "switch" });
    });
  }

  function replay(direction: "undo" | "redo"): boolean {
    if (locked.size > 0 || !seams.canWrite()) return false;
    return mutate(() => {
      const replayed = seams.timeline.replay(direction, (entry, next) => {
        replaceContents(draftState(entry.draftId), next);
        entry.companion?.[direction]();
        // Replay always makes the entry's draft active, including when another draft is active; a known frame is revealed before that switch.
        if (entry.focus?.cardId) seams.revealDraft(entry.focus.draftId, entry.focus.cardId);
        else seams.revealDraft(entry.draftId);
        if (activeId() !== entry.draftId) activate(entry.draftId);
      });
      if (replayed) project({ kind: "edit" });
      return replayed;
    });
  }

  function clear(id: string, event: DraftProjectionEvent, expectedRevision?: number): boolean {
    const draft = draftState(id);
    if (!canEdit(id) || (expectedRevision !== undefined && draft.revision !== expectedRevision)) return false;
    mutate(() => {
      replaceContents(draft, EMPTY);
      seams.timeline.discardDraftHistory(id);
      if (id === activeId()) project(event);
    });
    return true;
  }

  function get(id: string): DraftChangesSnapshot {
    const draft = drafts.get(id);
    return {
      draftId: id,
      revision: draft?.revision ?? 0,
      changes: draft?.contents.changes ?? [],
      structuralChanges: draft?.contents.structuralChanges ?? [],
      ...seams.timeline.status(),
    };
  }

  function getActive(): DraftChangesSnapshot {
    if (!activeSnapshot) {
      const draft = draftState();
      activeSnapshot = Object.freeze({ draftId: draft.id, revision: draft.revision, ...draft.contents, ...seams.timeline.status() });
    }
    return activeSnapshot;
  }

  function getDraft(id: string): Draft | null {
    const target = targetFromKey(id);
    if (!target) return null;
    const { revision, changes, structuralChanges } = get(id);
    return {
      id,
      target,
      revision,
      contents: { changes, structuralChanges },
    };
  }

  function persisted(): PersistedDrafts {
    const saved: PersistedDraft[] = [...drafts.values()].flatMap(({ id, revision, contents }) => {
      const target = targetFromKey(id);
      if (!target || contents.changes.length + contents.structuralChanges.length === 0) return [];
      return [{
        target,
        revision,
        contents: {
          changes: contents.changes.flatMap((change) => {
            const serialized = serializeChange(change);
            return serialized ? [serialized] : [];
          }),
          structuralChanges: contents.structuralChanges,
        },
      }];
    });
    const files = filesIn(saved);
    return { schemaVersion: 2, projectId, drafts: saved, code: [...code].filter(([path]) => files.has(path)) };
  }

  function restore(): void {
    const raw = persistent ? seams.storage.read(storageKey()) : null;
    const stored: unknown = raw ? JSON.parse(raw) : null;
    if (!isPersistedDrafts(stored, projectId)) return;
    if (isCode(stored.code)) for (const [path, version] of stored.code) code.set(path, version);
    for (const draft of stored.drafts) {
      const ofComponents = isOldComponentsTarget(draft.target);
      const state = draftState(targetKey(ofComponents ? applicationTarget() : draft.target));
      const page = pageOfOldTarget(draft.target);
      const adopt = <T extends ChangeRecord | StructuralChange>(record: T): T => page === null ? record : adoptPageEdit(record, page);
      const contents: DraftContents = {
        changes: draft.contents.changes.map((change) => adopt(deserializeChange(change))),
        structuralChanges: draft.contents.structuralChanges.map(adopt),
      };
      state.contents = frozenContents(foldPageDrafts(state.contents, ofComponents ? adoptComponentsDraft(contents) : contents));
      state.revision = Math.max(state.revision, draft.revision);
    }
  }

  seams.timeline.subscribe(activeChanged);

  return {
    getActive,
    subscribeActive(listener) {
      activeListeners.add(listener);
      return () => activeListeners.delete(listener);
    },
    get,
    ids: () => [...drafts.keys()],
    getDraft,
    getSnapshot() {
      if (!draftsSnapshot) {
        draftsSnapshot = { projectId, drafts: [...drafts.keys()].flatMap((id) => getDraft(id) ?? []) };
      }
      return draftsSnapshot;
    },
    subscribe(listener) {
      draftListeners.add(listener);
      return () => draftListeners.delete(listener);
    },
    canEdit,
    isLocked: (id) => id === undefined ? locked.size > 0 : locked.has(id),
    lock(id) {
      if (locked.has(id)) throw new Error("This unlinked frame is already saving.");
      locked.add(id);
      return () => { locked.delete(id); };
    },
    relocate,
    getCode: () => code,
    takeCode,
    activate,

    commitChanges(incoming) {
      if (incoming.length === 0) return "unchanged";
      const contents = draftState().contents;
      const changes = incoming.reduce((current, change) => mergeChange(current, change), [...contents.changes]);
      if (sameEffectiveChanges([...contents.changes], changes)) return "unchanged";
      return commitActive({ ...contents, changes }, { kind: "edit" }) ? "applied" : "blocked";
    },
    revertChange(change) {
      const contents = draftState().contents;
      const changes = contents.changes.filter((candidate) => changeKey(candidate) !== changeKey(change));
      return changes.length !== contents.changes.length && commitActive({ ...contents, changes });
    },
    discardChanges(target) {
      const contents = draftState().contents;
      const changes = contents.changes.filter((change) => target.kind === "selector"
        ? selectorForChange(change) !== target.selector
        : !isElementChange(change) || change.instanceOverride?.id !== target.id);
      return changes.length !== contents.changes.length && commitActive({ ...contents, changes });
    },
    commitStructuralChange(change) {
      const contents = draftState().contents;
      if (contents.structuralChanges.some((candidate) => candidate.id === change.id)) return false;
      return commitActive({ ...contents, structuralChanges: [...contents.structuralChanges, change] });
    },
    revertStructuralChange(changeId) {
      const contents = draftState().contents;
      const structuralChanges = contents.structuralChanges.filter((change) => change.id !== changeId);
      return structuralChanges.length !== contents.structuralChanges.length && commitActive({ ...contents, structuralChanges });
    },
    commitContents: (next) => !sameDraftContents(draftState().contents, next) && commitActive(next),
    undo: () => replay("undo"),
    redo: () => replay("redo"),
    reconcile(id, verifiedKeys, verifiedStructuralIds) {
      if (!canEdit(id)) return 0;
      const draft = draftState(id);
      const retain = (value: DraftContents): DraftContents => ({
        changes: value.changes.filter((change) => !verifiedKeys.has(changeKey(change))),
        structuralChanges: value.structuralChanges.filter((change) => !verifiedStructuralIds.has(change.id)),
      });
      const next = retain(draft.contents);
      const removed = draft.contents.changes.length - next.changes.length
        + draft.contents.structuralChanges.length - next.structuralChanges.length;
      if (removed === 0) return 0;
      mutate(() => {
        replaceContents(draft, next);
        seams.timeline.pruneDraftHistory(id, retain, sameDraftContents);
        if (id === activeId()) project({ kind: "reconcile", structuralIds: verifiedStructuralIds });
      });
      return removed;
    },
    clear: (id, expectedRevision) => clear(id, { kind: "edit" }, expectedRevision),
    clearActive: () => clear(activeId(), { kind: "reset" }),
    discardActive: (companion) => commitActive(EMPTY, { kind: "reset" }, companion),
    forget(id) {
      if (!drafts.has(id) || locked.has(id)) return;
      mutate(() => {
        seams.timeline.discardDraftHistory(id);
        drafts.delete(id);
        contentsChanged();
        if (id === activeId()) project({ kind: "edit" });
      });
    },

    load(nextProjectId, options = {}) {
      mutate(() => {
        projectId = nextProjectId;
        persistent = options.persistent ?? true;
        resetContents();
        try {
          restore();
        } catch {
          resetContents();
        }
        contentsChanged();
        project({ kind: "switch" });
      });
    },
    persist() {
      if (!projectId || !persistent || !seams.canWrite()) return;
      try {
        seams.storage.write(storageKey(), JSON.stringify(persisted()));
      } catch {
        return;
      }
    },
    discardAll() {
      if (projectId && persistent && seams.canWrite()) {
        try { seams.storage.remove(storageKey()); } catch { return; }
      }
      mutate(() => {
        resetContents();
        contentsChanged();
        project({ kind: "reset" });
      });
    },
    reset() {
      mutate(() => {
        projectId = "";
        persistent = true;
        resetContents();
        contentsChanged();
      });
    },
  };
}
