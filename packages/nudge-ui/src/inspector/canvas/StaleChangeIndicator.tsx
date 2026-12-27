import type { ReactElement } from "react";
import { useSyncExternalStore } from "react";
import { isPreviewableChange, isTokenChange, type ChangeRecord } from "../changes/types.ts";
import { changeKey, isMainComponentEdit } from "../changes/model.ts";
import {
  getAnyPreviewDiagnostic,
  getPreviewDiagnosticRevision,
  subscribePreviewDiagnostics,
} from "../changes/previewDiagnostics.ts";
import { pageRoute } from "../drafts/model.ts";
import { draftIdForCard, getActiveDraftChanges } from "../drafts/store.ts";
import { getCanvasCards } from "./canvasStore.ts";
import { contentSourceUrl } from "./frameContent.ts";
import { getRegisteredFrames } from "./projection.ts";
import { isVerificationPending } from "./staleChangeDetector.ts";

interface Props {
  change: ChangeRecord;
}

export function StaleChangeIndicator({ change }: Props): ReactElement | null {
  useSyncExternalStore(
    subscribePreviewDiagnostics,
    getPreviewDiagnosticRevision,
    getPreviewDiagnosticRevision,
  );
  if (!isPreviewableChange(change)) return null;
  const result = getAnyPreviewDiagnostic(changeKey(change))?.result;
  if (result === undefined) {
    if (isVerificationPending()) {
      return (
        <span className="changes__verifying" data-test="stale-verifying">
          Verifying...
        </span>
      );
    }
    return null;
  }

  if (result.status === "applied") {
    return (
      <span className="changes__diagnostic" data-test="preview-applied" data-status="applied">
        Preview active
      </span>
    );
  }

  if (result.reason === "target-missing") {
    // A component does not have to be on the pages that are open.
    if (isMainComponentEdit(change)) return null;
    const { page } = change;
    const cards = getCanvasCards().filter(({ id, content }) => page === undefined
      ? draftIdForCard(id) === getActiveDraftChanges().draftId
      : content.kind !== "iteration" && pageRoute(contentSourceUrl(content)) === page);
    if (page !== undefined && cards.length === 0) {
      return (
        <span className="changes__diagnostic" data-test="stale-other-page" title={page}>
          Made on another page
        </span>
      );
    }
    // The page that has the element may not have loaded yet.
    if (cards.some(({ id }) => !getRegisteredFrames().has(id))) return null;
    return (
      <span className="changes__stale" data-test="stale-missing">
        Source missing — this edit may be stale
      </span>
    );
  }

  if (result.reason === "token-drift") {
    if (isTokenChange(change)) {
      return (
        <span className="changes__stale" data-test="stale-token-drift">
          Token baseline has changed
        </span>
      );
    }

    return null;
  }

  return (
    <span className="changes__conflict" data-test="preview-conflict">
      Preview Blocked (
      {result.reason
        ? result.reason.replace(/-/g, " ")
        : "Unknown"}
      )
    </span>
  );
}
