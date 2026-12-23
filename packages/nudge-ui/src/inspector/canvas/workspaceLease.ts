import { createUniqueId } from "../runtime/uniqueId.ts";
import { getNudgeUiRuntimeConfig } from "../runtime/runtimeConfig.ts";

export interface WorkspaceLease {
  ownerId: string;
  projectId: string;
  acquiredAt: number;
  lastHeartbeat: number;
  ownerActive?: boolean;
  /** Another window wants to know whether the owner is still there. The owner answers by renewing its lease. */
  questioned?: boolean;
}

const LEASE_KEY_PREFIX = "nudge-ui:";
const HEARTBEAT_INTERVAL_MS = 5000;
const LEASE_EXPIRY_MS = 15000;
const ANSWER_MS = 500;

function leaseKey(): string {
  return `${LEASE_KEY_PREFIX}${getNudgeUiRuntimeConfig().projectId}:lease`;
}

function watchLeaseChanges(onChange: () => void): () => void {
  const key = leaseKey();
  const changed = (event: StorageEvent): void => {
    if (event.key === key) onChange();
  };
  window.addEventListener("storage", changed);
  return () => window.removeEventListener("storage", changed);
}

export function readLeaseRaw(): WorkspaceLease | null {
  try {
    const raw = localStorage.getItem(leaseKey());
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object") return null;
    // SAFETY: JSON.parse returns unknown; we narrow only the known lease fields below.
    const l = parsed as {
      ownerId?: unknown;
      projectId?: unknown;
      acquiredAt?: unknown;
      lastHeartbeat?: unknown;
      ownerActive?: unknown;
      questioned?: unknown;
    };
    if (
      typeof l.ownerId !== "string" ||
      typeof l.projectId !== "string" ||
      typeof l.acquiredAt !== "number" ||
      typeof l.lastHeartbeat !== "number"
    ) {
      return null;
    }
    return {
      ownerId: l.ownerId,
      projectId: l.projectId,
      acquiredAt: l.acquiredAt,
      lastHeartbeat: l.lastHeartbeat,
      ownerActive: l.ownerActive === true,
      questioned: l.questioned === true,
    };
  } catch {
    return null;
  }
}

function writeLease(lease: WorkspaceLease): void {
  try {
    localStorage.setItem(leaseKey(), JSON.stringify(lease));
  } catch {
  }
}

function deleteLease(): void {
  try {
    localStorage.removeItem(leaseKey());
  } catch {
  }
}

export function isLeaseExpired(lease: WorkspaceLease, now: number = Date.now()): boolean {
  return now - lease.lastHeartbeat > LEASE_EXPIRY_MS;
}

export function isDocumentActive(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

let currentOwnerId: string | null = null;
let acquiredAt = 0;
let stopWatchingLease: (() => void) | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let ownsLease = false;
let writeGuardEnabled = false;
const ownershipListeners = new Set<(hasLease: boolean) => void>();

function notifyOwnershipListeners(): void {
  const snapshot = ownsLease;
  for (const listener of ownershipListeners) {
    try {
      listener(snapshot);
    } catch {
    }
  }
}

function startHeartbeat(): void {
  if (heartbeatTimer) return;
  heartbeatTimer = setInterval(() => {
    if (!currentOwnerId || !ownsLease) return;
    const existing = readLeaseRaw();
    if (!existing || existing.ownerId !== currentOwnerId) {
      loseOwnership();
      return;
    }
    renewLease();
  }, HEARTBEAT_INTERVAL_MS);
  window.addEventListener("focus", scheduleActivityReport);
  window.addEventListener("blur", scheduleActivityReport);
  document.addEventListener("visibilitychange", scheduleActivityReport);
}

function stopHeartbeat(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  window.removeEventListener("focus", scheduleActivityReport);
  window.removeEventListener("blur", scheduleActivityReport);
  document.removeEventListener("visibilitychange", scheduleActivityReport);
}

function scheduleActivityReport(): void {
  setTimeout(reportActivity, 0);
}

function reportActivity(): void {
  if (!currentOwnerId || !ownsLease) return;
  const existing = readLeaseRaw();
  if (!existing || existing.ownerId !== currentOwnerId) return;
  if (existing.ownerActive !== isDocumentActive()) renewLease();
}

function loseOwnership(): void {
  ownsLease = false;
  stopHeartbeat();
  notifyOwnershipListeners();
}

function renewLease(): void {
  writeLease({
    ownerId: currentOwnerId!,
    projectId: getNudgeUiRuntimeConfig().projectId,
    acquiredAt,
    lastHeartbeat: Date.now(),
    ownerActive: isDocumentActive(),
  });
}

function takeLease(): void {
  acquiredAt = Date.now();
  renewLease();
  ownsLease = true;
  startHeartbeat();
  stopWatchingLease ??= watchLeaseChanges(leaseChanged);
  notifyOwnershipListeners();
}

export function acquireLease(): boolean {
  if (currentOwnerId) {
    const existing = readLeaseRaw();
    if (
      existing &&
      existing.ownerId === currentOwnerId &&
      !isLeaseExpired(existing)
    ) {
      if (!ownsLease) {
        ownsLease = true;
        startHeartbeat();
        notifyOwnershipListeners();
      }
      return true;
    }
    loseOwnership();
  }

  currentOwnerId = createUniqueId();
  const existing = readLeaseRaw();

  if (existing && !isLeaseExpired(existing) && (existing.ownerActive || !isDocumentActive())) {
    return false;
  }

  takeLease();
  return true;
}

export function requestTakeover(): boolean {
  if (!currentOwnerId) {
    currentOwnerId = createUniqueId();
  }
  takeLease();
  return true;
}

export function watchForTakeover(onTakeover: () => void): () => void {
  const take = () => {
    stop();
    if (!ownsLease) requestTakeover();
    onTakeover();
  };
  const takeWhenActive = () => {
    if (isDocumentActive()) take();
  };
  stopWatchingLease ??= watchLeaseChanges(leaseChanged);
  const owner = readLeaseRaw();
  if (owner) writeLease({ ...owner, questioned: true });
  // A window that was closed without giving up its lease does not answer.
  const answer = setTimeout(() => {
    if (readLeaseRaw()?.questioned !== false) takeWhenActive();
  }, ANSWER_MS);
  function stop(): void {
    clearTimeout(answer);
    window.removeEventListener("focus", take);
    document.removeEventListener("visibilitychange", takeWhenActive);
    window.removeEventListener("pointerdown", take, true);
    window.removeEventListener("keydown", take, true);
  }
  window.addEventListener("focus", take);
  document.addEventListener("visibilitychange", takeWhenActive);
  window.addEventListener("pointerdown", take, true);
  window.addEventListener("keydown", take, true);
  return stop;
}

export function enableWriteGuard(): void {
  writeGuardEnabled = true;
}

export function canWriteWorkspace(): boolean {
  return !writeGuardEnabled || hasWriteLease();
}

export function releaseLease(): void {
  stopWatchingLease?.();
  stopWatchingLease = null;
  if (!ownsLease) return;
  stopHeartbeat();
  const existing = readLeaseRaw();
  if (existing && existing.ownerId === currentOwnerId) {
    deleteLease();
  }
  ownsLease = false;
  currentOwnerId = null;
  notifyOwnershipListeners();
}

export function hasWriteLease(): boolean {
  if (!ownsLease) return false;
  const existing = readLeaseRaw();
  if (!existing || existing.ownerId !== currentOwnerId) {
    loseOwnership();
    return false;
  }
  // Timers stop while a laptop sleeps and slow down in a hidden tab. Nobody else came for the lease in the meantime.
  if (isLeaseExpired(existing)) renewLease();
  return true;
}

export function getActiveLeaseOwner(): { ownerId: string; acquiredAt: number } | null {
  const existing = readLeaseRaw();
  if (!existing || isLeaseExpired(existing)) return null;
  return { ownerId: existing.ownerId, acquiredAt: existing.acquiredAt };
}

export function getOwnerId(): string | null {
  return currentOwnerId;
}

export function subscribeOwnership(listener: (hasLease: boolean) => void): () => void {
  ownershipListeners.add(listener);
  return () => {
    ownershipListeners.delete(listener);
  };
}

function leaseChanged(): void {
  if (!ownsLease) return;
  const lease = readLeaseRaw();
  if (lease?.ownerId === currentOwnerId) {
    if (lease.questioned) renewLease();
    return;
  }
  // What the previous owner wrote last can arrive after this window took over.
  if (!lease || lease.acquiredAt < acquiredAt) renewLease();
  else loseOwnership();
}
