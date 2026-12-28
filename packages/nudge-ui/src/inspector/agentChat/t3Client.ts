import { useSyncExternalStore } from "react";
import { NUDGE_UI_T3_PATH } from "../../transport/routes.ts";
import { NO_T3, type T3Message, type T3Status } from "../../transport/t3Code.ts";
import { isPageSurface } from "../canvas/pageSurface.ts";
import { isNudgeUiDev } from "../runtime/devFlag.ts";
import { getNudgeUiRuntimeConfig, isDemoRuntime } from "../runtime/runtimeConfig.ts";
import { inspectorStorage } from "../runtime/inspectorStorage.ts";

const READ_TIMEOUT_MS = 25_000;
const SEND_TIMEOUT_MS = 45_000;

let status: T3Status = NO_T3;
let chosen: string | null = null;
let restored = false;
const listeners = new Set<() => void>();

function publish(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function storageKey(): string {
  return `nudge-ui:t3-chat:${getNudgeUiRuntimeConfig().projectId}`;
}

/** Asks the dev server again; a chat may have been started or renamed since. */
export async function refreshT3Status(): Promise<void> {
  // A page inspected in place, or the demo, has no dev server of Nudge's to ask.
  if (!isNudgeUiDev() || isDemoRuntime() || isPageSurface()) return;
  try {
    const response = await fetch(NUDGE_UI_T3_PATH, { cache: "no-store", signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
    if (!response.ok) return;
    const next = await response.json() as T3Status;
    if (!next.available && status.available) return;
    status = next;
    publish();
  } catch {
    // Without an answer the panel stays as it was.
  }
}

export function useT3Status(): T3Status {
  return useSyncExternalStore(subscribe, () => status, () => status);
}

/** The chosen chat, or the one whose agent runs the app. Never a guess: a wrong chat would act on the message. */
function currentChat(): string | null {
  if (!restored) {
    restored = true;
    chosen = inspectorStorage()?.getItem(storageKey()) ?? null;
  }
  const listed = (id: string | null): boolean => status.chats.some((chat) => chat.id === id);
  return listed(chosen) ? chosen : listed(status.startedBy) ? status.startedBy : null;
}

export function useT3Chat(): string | null {
  return useSyncExternalStore(subscribe, currentChat, currentChat);
}

export function chooseT3Chat(id: string): void {
  restored = true;
  chosen = id;
  try { inspectorStorage()?.setItem(storageKey(), id); } catch { /* It is still chosen for this visit. */ }
  publish();
}

export async function sendToT3(message: T3Message): Promise<void> {
  let response: Response;
  try {
    response = await fetch(NUDGE_UI_T3_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch {
    throw new Error("The dev server did not answer. Look in T3 Code before sending again, in case the message arrived.");
  }
  if (response.ok) return;
  const { error } = await response.json().catch(() => ({})) as { readonly error?: string };
  throw new Error(error ?? "The message could not be sent. Try again.");
}
