import { beginPreviewAttempt } from "../changes/previewDiagnostics.ts";
import { verifyPreviewChanges } from "../changes/previewVerification.ts";
import { getDraftForCard } from "../drafts/store.ts";
import { isOriginalPreviewActive } from "../shell/originalPreview.ts";
import { isPagePaused } from "./frameActivity.ts";
import { getCanonicalFrameProjection, getCanvasPreviewDocument, isCanvasCanonicalProjectionRevisionCurrent } from "./projection.ts";

/** Checks that the edits a frame has applied can be seen in it, for the warnings in the panel. */
export function verifyFrameEdits(cardId: string, page: Document | null, revision: number): void {
  if (!page || isPagePaused(page) || isOriginalPreviewActive()) return;
  const plan = getCanonicalFrameProjection(cardId, revision);
  const draft = getDraftForCard(cardId);
  if (!plan || !draft || !isCanvasCanonicalProjectionRevisionCurrent(page, revision)) return;
  const attempt = beginPreviewAttempt(getCanvasPreviewDocument(cardId), plan.draftRevision);
  if (!attempt) return;
  verifyPreviewChanges({
    changes: draft.contents.changes,
    document: page,
    attempt,
    targetFor: () => null,
    isCurrent: () => isCanvasCanonicalProjectionRevisionCurrent(page, revision),
    retryAnimation: (run) => window.setTimeout(run, 300),
  });
}
