import { changeKey } from "../changes/model.ts";
import type { ChangeRecord } from "../changes/types.ts";
import type { StructuralChange } from "../changes/structuralTypes.ts";
import { wakePage } from "../canvas/frameActivity.ts";
import { getDraftChanges, getActiveDraftChanges, subscribeActiveDraftChanges } from "../drafts/store.ts";
import { documentRevisions, subscribeDocumentRevision } from "../tokens/resolution/cssomCollector.ts";
import {
  captureHandoffOwner,
  handoffChangeFingerprint,
  handoffStructuralFingerprint,
  verifyAndReconcileHandoff,
  type HandoffOwner,
} from "./handoffVerification.ts";
import { isDraftTarget, pageOfOldTarget, targetKey } from "../drafts/model.ts";
import { adoptPageEdit } from "../drafts/oldPageDrafts.ts";
import { relocateChange, relocateStructuralChange, type SourceMoves } from "../drafts/relocate.ts";

export interface ClipboardHandoffFingerprint {
  readonly key: string;
  readonly fingerprint: string;
}

interface ClipboardDraftHandoff {
  readonly owner: HandoffOwner;
  readonly changes: readonly ClipboardHandoffFingerprint[];
  readonly structuralChanges: readonly ClipboardHandoffFingerprint[];
}

export interface ClipboardHandoffSnapshot {
  readonly drafts: readonly ClipboardDraftHandoff[];
}

const checkpoints = new Map<string, ClipboardDraftHandoff>();
let revision = 0;
const reconciledCounts = new Map<string, number>();
const listeners = new Set<() => void>();
let pagesToCheck: ReadonlySet<string> | null = null;

function notify(): void {
  revision += 1;
  pagesToCheck = null;
  for (const listener of listeners) listener();
}

function isFingerprint(value: unknown): value is ClipboardHandoffFingerprint {
  if (!value || typeof value !== "object") return false;
  const entry = value as ClipboardHandoffFingerprint;
  return typeof entry.key === "string" && entry.key.length > 0 && entry.key.length <= 16_384
    && typeof entry.fingerprint === "string" && entry.fingerprint.length > 0 && entry.fingerprint.length <= 1_048_576;
}

export function isClipboardHandoffSnapshot(value: unknown): value is ClipboardHandoffSnapshot | null {
  if (value === null) return true;
  if (!value || typeof value !== "object") return false;
  const snapshot = value as ClipboardHandoffSnapshot;
  if (!Array.isArray(snapshot.drafts) || snapshot.drafts.length > 512) return false;
  const ids = new Set<string>();
  for (const draft of snapshot.drafts) {
    const owner = draft?.owner;
    if (!owner || typeof owner.draftId !== "string" || ids.has(owner.draftId)
      || !Number.isSafeInteger(owner.draftRevision) || owner.draftRevision < 0 || !isDraftTarget(owner.target)
      || !Array.isArray(owner.frameIds) || owner.frameIds.some((id: unknown) => typeof id !== "string")
      || !Array.isArray(draft.changes) || !Array.isArray(draft.structuralChanges)
      || draft.changes.length + draft.structuralChanges.length > 10_000
      || !draft.changes.every(isFingerprint) || !draft.structuralChanges.every(isFingerprint)
      || new Set(draft.changes.map((entry: ClipboardHandoffFingerprint) => entry.key)).size !== draft.changes.length
      || new Set(draft.structuralChanges.map((entry: ClipboardHandoffFingerprint) => entry.key)).size !== draft.structuralChanges.length) return false;
    ids.add(owner.draftId);
  }
  return true;
}

function fingerprintSnapshot(owner: HandoffOwner, changes: readonly ChangeRecord[], structuralChanges: readonly StructuralChange[]): ClipboardDraftHandoff {
  return {
    owner: structuredClone(owner),
    changes: changes.map((change) => ({ key: changeKey(change), fingerprint: handoffChangeFingerprint(change) })),
    structuralChanges: structuralChanges.map((change) => ({ key: change.id, fingerprint: handoffStructuralFingerprint(change) })),
  };
}

export function recordClipboardHandoff(changes: readonly ChangeRecord[], structuralChanges: readonly StructuralChange[] = [], owner = captureHandoffOwner()): void {
  checkpoints.set(owner.draftId, fingerprintSnapshot(owner, changes, structuralChanges));
  reconciledCounts.delete(owner.draftId);
  notify();
}

/** A fingerprint is the sent record as JSON, so the record can be read back, changed and fingerprinted again. */
function rewriteFingerprints(
  draft: ClipboardDraftHandoff,
  rewriteChange: (change: ChangeRecord) => ChangeRecord,
  rewriteStructure: (change: StructuralChange) => StructuralChange,
): ClipboardDraftHandoff {
  const records = <T>(entries: readonly ClipboardHandoffFingerprint[], rewrite: (record: T) => T): T[] =>
    entries.flatMap((entry) => {
      try { return [rewrite(JSON.parse(entry.fingerprint) as T)]; } catch { return []; }
    });
  return fingerprintSnapshot(draft.owner, records(draft.changes, rewriteChange), records(draft.structuralChanges, rewriteStructure));
}

function foldFingerprints(
  older: readonly ClipboardHandoffFingerprint[] = [],
  newer: readonly ClipboardHandoffFingerprint[],
): ClipboardHandoffFingerprint[] {
  return [...new Map([...older, ...newer].map((entry) => [entry.key, entry])).values()];
}

/** Runs before the drafts themselves move, because a sent edit that no longer matches its checkpoint is forgotten. */
export function relocateClipboardHandoff(moves: SourceMoves): void {
  for (const [id, draft] of checkpoints) {
    checkpoints.set(id, rewriteFingerprints(draft, (change) => relocateChange(change, moves), (change) => relocateStructuralChange(change, moves)));
  }
  if (checkpoints.size > 0) notify();
}

export function getClipboardHandoffSnapshot(): ClipboardHandoffSnapshot | null {
  return checkpoints.size ? structuredClone({ drafts: [...checkpoints.values()] }) : null;
}

export function hydrateClipboardHandoff(value: ClipboardHandoffSnapshot | null): void {
  checkpoints.clear();
  for (const draft of value?.drafts ?? []) {
    const page = pageOfOldTarget(draft.owner.target);
    if (page === null) {
      checkpoints.set(draft.owner.draftId, structuredClone(draft));
      continue;
    }
    const owner: HandoffOwner = { ...draft.owner, draftId: targetKey(draft.owner.target), target: { kind: "application" } };
    const adopted = rewriteFingerprints({ ...draft, owner }, (change) => adoptPageEdit(change, page), (change) => adoptPageEdit(change, page));
    const folded = checkpoints.get(owner.draftId);
    checkpoints.set(owner.draftId, {
      owner,
      changes: foldFingerprints(folded?.changes, adopted.changes),
      structuralChanges: foldFingerprints(folded?.structuralChanges, adopted.structuralChanges),
    });
  }
  reconciledCounts.clear();
  notify();
}

export function clearClipboardHandoff(): void {
  if (!checkpoints.size && !reconciledCounts.size) return;
  checkpoints.clear();
  reconciledCounts.clear();
  notify();
}

export function subscribeClipboardHandoff(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getClipboardHandoffRevision(): number { return revision; }
export function getLastClipboardReconciledCount(): number { return reconciledCounts.get(getActiveDraftChanges().draftId) ?? 0; }

function matchingRecords(snapshot: ClipboardDraftHandoff) {
  const workspace = getDraftChanges(snapshot.owner.draftId);
  const changes = new Map(snapshot.changes.map((entry) => [entry.key, entry.fingerprint]));
  const structures = new Map(snapshot.structuralChanges.map((entry) => [entry.key, entry.fingerprint]));
  return {
    changes: workspace.changes.filter((change) => changes.get(changeKey(change)) === handoffChangeFingerprint(change)),
    structuralChanges: workspace.structuralChanges.filter((change) => structures.get(change.id) === handoffStructuralFingerprint(change)),
  };
}

export function getClipboardHandoffRecords(draftId: string): { changes: ChangeRecord[]; structuralChanges: StructuralChange[] } {
  const snapshot = checkpoints.get(draftId);
  return snapshot ? matchingRecords(snapshot) : { changes: [], structuralChanges: [] };
}

/** The live pages with copied edits that are not known to be in the code yet. */
export function getPagesToCheck(): ReadonlySet<string> {
  return pagesToCheck ??= new Set([...checkpoints.values()].map(matchingRecords)
    .flatMap(({ changes, structuralChanges }) => [...changes, ...structuralChanges])
    .flatMap(({ page }) => page ?? []));
}

function pruneCheckpoints(): void {
  let changed = false;
  for (const [id, snapshot] of checkpoints) {
    const matching = matchingRecords(snapshot);
    if (matching.changes.length === snapshot.changes.length && matching.structuralChanges.length === snapshot.structuralChanges.length) continue;
    changed = true;
    if (matching.changes.length + matching.structuralChanges.length === 0) checkpoints.delete(id);
    else checkpoints.set(id, fingerprintSnapshot(snapshot.owner, matching.changes, matching.structuralChanges));
  }
  if (changed) notify();
}

export async function reconcileClipboardHandoff(doc: Document = document): Promise<number> {
  let removed = 0;
  for (const snapshot of [...checkpoints.values()]) {
    const matching = matchingRecords(snapshot);
    if (matching.changes.length + matching.structuralChanges.length === 0) continue;
    const count = await verifyAndReconcileHandoff({ owner: snapshot.owner, ...matching }, doc);
    if (count > 0) reconciledCounts.set(snapshot.owner.draftId, count);
    removed += count;
  }
  pruneCheckpoints();
  if (removed > 0) {
    notify();
  }
  return removed;
}

const CHECK_DELAY_MS = 450;
const MAX_CHECK_DELAY_MS = 8_000;

/**
 * A check takes the copied edits off the page for a moment, and in a frame of the canvas that can be seen. So one that finds
 * nothing doubles the time until the next, for pages that keep changing.
 */
export function startClipboardHandoffController(doc: Document = document): () => void {
  const view = doc.defaultView;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let checking = false;
  let stopped = false;
  let interval = CHECK_DELAY_MS;
  let lastCheckEndedAt = -Infinity;
  const run = () => {
    timer = null;
    if (stopped || checking || !checkpoints.size) return;
    if (wakePage(doc)) return schedule();
    checking = true;
    void reconcileClipboardHandoff(doc).then((removed) => {
      interval = removed > 0 ? CHECK_DELAY_MS : Math.min(interval * 2, MAX_CHECK_DELAY_MS);
    }, () => undefined).finally(() => {
      lastCheckEndedAt = Date.now();
      setTimeout(() => { checking = false; }, 0);
    });
  };
  const schedule = () => {
    if (stopped || checking || !checkpoints.size || timer !== null) return;
    timer = setTimeout(run, Math.max(CHECK_DELAY_MS, lastCheckEndedAt + interval - Date.now()));
  };
  const returned = () => {
    interval = CHECK_DELAY_MS;
    lastCheckEndedAt = -Infinity;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    schedule();
  };
  const visible = () => { if (doc.visibilityState === "visible") returned(); };
  documentRevisions(doc);
  const stopRevision = subscribeDocumentRevision(doc, schedule);
  const stopChanges = subscribeActiveDraftChanges(pruneCheckpoints);
  const stopHandoff = subscribeClipboardHandoff(() => { interval = CHECK_DELAY_MS; });
  view?.addEventListener("focus", returned);
  view?.addEventListener("pageshow", returned);
  doc.addEventListener("visibilitychange", visible);
  schedule();
  return () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    stopRevision();
    stopChanges();
    stopHandoff();
    view?.removeEventListener("focus", returned);
    view?.removeEventListener("pageshow", returned);
    doc.removeEventListener("visibilitychange", visible);
  };
}
