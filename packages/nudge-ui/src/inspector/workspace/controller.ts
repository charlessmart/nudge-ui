import {
  getCanvasCards,
  getFocusedCardId,
  getSelectedCardId,
  subscribe as subscribeCanvas,
  setCanvasHistoryActivator,
} from "../canvas/canvasStore.ts";
import { subscribeCanvasView } from "../canvas/viewStore.ts";
import { loadComments, relocateComments } from "../comments/store.ts";
import {
  loadDrafts,
  activateDraft,
  activateDraftForCard,
  draftIdForCard,
  forgetDraft,
  getActiveDraftChanges,
  isDraftLocked,
  relocateDrafts,
  subscribeDrafts,
} from "../drafts/store.ts";
import { applicationTarget, targetKey } from "../drafts/model.ts";
import { iterationId, contentEditTarget } from "../canvas/frameContent.ts";
import { setFrameLifecycle } from "../canvas/frameLifecycle.ts";
import { projectSourceMoves } from "../canvas/projection.ts";
import { removeHtmlArtifact } from "../iterations/client.ts";
import { subscribeKnownArtifacts } from "../iterations/arrivals.ts";
import {
  hydrateSession,
  enableAutoSave,
  scheduleAutoSave,
  flushAutoSave,
  resetAutoSave,
} from "../canvas/sessionStore.ts";
import { releaseLease } from "../canvas/workspaceLease.ts";
import { relocateClipboardHandoff, subscribeClipboardHandoff } from "../prompt/clipboardHandoff.ts";
import { getNudgeUiRuntimeConfig } from "../runtime/runtimeConfig.ts";
import { releaseDetachedIterations } from "./timeline.ts";

export function startWorkspaceController() {
  const config = getNudgeUiRuntimeConfig();
  const persistent = config.demo !== true;
  loadComments();
  loadDrafts(config.projectId, { persistent });
  const result = persistent ? hydrateSession() : { restored: false };
  const save = persistent ? scheduleAutoSave : () => undefined;
  setFrameLifecycle({
    canEdit: () => !isDraftLocked(),
    release: (released, remaining) => {
      const artifactId = iterationId(released);
      if (!artifactId) return;
      if (remaining.some((content) => iterationId(content) === artifactId)) return;
      forgetDraft(targetKey(contentEditTarget(released)));
      void removeHtmlArtifact(artifactId).catch((error: unknown) => {
        console.warn("Nudge UI could not remove an unused unlinked frame:", error);
      });
    },
  });
  let active = "";
  const synchronize = () => {
    const cardId = getSelectedCardId() ?? getFocusedCardId() ?? getCanvasCards()[0]?.id;
    const draftId = (cardId && draftIdForCard(cardId)) || targetKey(applicationTarget());
    const next = `${cardId ?? ""}\n${draftId}`;
    if (next === active && getActiveDraftChanges().draftId === draftId) return;
    active = next;
    activateDraft(draftId, cardId);
  };
  synchronize();
  setCanvasHistoryActivator(activateDraftForCard);
  if (persistent) enableAutoSave();
  const stopCanvas = subscribeCanvas(() => {
    synchronize();
    save();
  });
  const stopView = subscribeCanvasView(save);
  const stopDrafts = subscribeDrafts(save);
  const stopClipboard = subscribeClipboardHandoff(save);
  const stopArtifacts = subscribeKnownArtifacts(save);
  const beforeunload = () => {
    flushAutoSave();
    releaseLease();
  };
  const pagehide = (event: PageTransitionEvent) => {
    flushAutoSave();
    if (event.persisted) return;
    releaseDetachedIterations();
    // A page that starts reloading while Nudge boots takes the lease after `beforeunload`; the next load would open blank.
    if (persistent) releaseLease();
  };
  // Another tab takes over as soon as the person switches to it, so save before they get there.
  const leaving = () => {
    if (document.visibilityState === "hidden" || !document.hasFocus()) flushAutoSave();
  };
  if (persistent) {
    window.addEventListener("beforeunload", beforeunload);
    window.addEventListener("blur", leaving);
    document.addEventListener("visibilitychange", leaving);
  }
  window.addEventListener("pagehide", pagehide);
  const moved = (event: Event) => {
    const moves = new Map((event as CustomEvent<[string, string][]>).detail);
    relocateClipboardHandoff(moves);
    projectSourceMoves(moves, () => relocateDrafts(moves));
    relocateComments(moves);
  };
  window.addEventListener("nudge-ui:moved", moved);
  return {
    restored: result.restored,
    dispose() {
      flushAutoSave();
      stopCanvas();
      stopView();
      stopDrafts();
      stopClipboard();
      stopArtifacts();
      window.removeEventListener("beforeunload", beforeunload);
      window.removeEventListener("blur", leaving);
      document.removeEventListener("visibilitychange", leaving);
      window.removeEventListener("pagehide", pagehide);
      window.removeEventListener("nudge-ui:moved", moved);
      setCanvasHistoryActivator(() => undefined);
      setFrameLifecycle(null);
      resetAutoSave();
    },
  };
}
