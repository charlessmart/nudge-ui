import {
  addCanvasIteration,
  duplicateCard,
  getCanvasCardLabel,
  batchCanvasChanges,
  getCanvasCards,
  canRemoveCanvasCard,
  removeCanvasCard,
  selectCard,
  type CanvasCard,
} from "../canvas/canvasStore.ts";
import { contentSourceUrl, flowStateOf, iterationId } from "../canvas/frameContent.ts";
import {
  getRegisteredFrames,
  projectDraftToDocument,
  isCanvasProjectionRevisionCurrent,
  projectToAllReadyCards,
} from "../canvas/projection.ts";
import { canEditDraft, draftIdForContent, forgetDraft, getDraftForCard, isDraftLocked } from "../drafts/store.ts";
import { htmlTarget, targetKey } from "../drafts/model.ts";
import { dropDesign, getDesignsOnDisk } from "../iterations/arrivals.ts";
import { createHtmlArtifact, removeHtmlArtifact } from "../iterations/client.ts";
import { captureHtmlIteration } from "../iterations/capture.ts";
import { discardDraftHistory } from "./timeline.ts";
import { canWriteWorkspace } from "../canvas/workspaceLease.ts";
import { isInlineTextEditingActive } from "../inline-text/inlineTextEditor.ts";

export function addLinkedFrame(cardId: string, dragged?: { x: number; y: number }): CanvasCard | null {
  const draft = getDraftForCard(cardId);
  if (!draft || draft.target.kind !== "application" || !canEditDraft(draft.id)) return null;
  return batchCanvasChanges(() => {
    const card = duplicateCard(cardId, dragged);
    if (card) selectCard(card.id);
    return card;
  });
}

/** What an unlinked copy is called, on the canvas and on disk: after what it shows, with a number once that is taken. */
function unlinkedTitle(source: CanvasCard): string {
  const { pathname } = new URL(contentSourceUrl(source.content));
  const name = iterationId(source.content) ? getCanvasCardLabel(source).replace(/ \d+$/, "")
    : flowStateOf(source.content)?.label ?? (pathname === "/" ? "Home" : pathname);
  const taken = new Set([
    ...getDesignsOnDisk().designs.map((design) => design.title),
    ...getCanvasCards().filter((card) => iterationId(card.content)).map((card) => card.title),
  ]);
  let title = name;
  for (let number = 2; taken.has(title); number += 1) title = `${name} ${number}`;
  return title;
}

export async function createIteration(cardId: string, position?: { x: number; y: number }): Promise<CanvasCard> {
  const source = getCanvasCards().find((card) => card.id === cardId);
  const frame = getRegisteredFrames().get(cardId);
  const draft = getDraftForCard(cardId);
  const document = frame?.contentDocument;
  if (source?.content.kind === "component") throw new Error("Component sheets cannot be iterated.");
  if (!source || !frame || !document || !draft) throw new Error("The source frame is no longer available.");
  if (!canEditDraft(draft.id)) throw new Error("This workspace is unavailable while saving or open in another tab.");
  if (isInlineTextEditingActive()) throw new Error("Finish editing the text before creating an unlinked frame.");
  const revision = await projectDraftToDocument(document, draft.contents);
  if (revision === null) throw new Error("The source preview is still updating. Try again.");
  try {
    const html = await captureHtmlIteration(frame);
    const current = getDraftForCard(cardId);
    if (current?.id !== draft.id || current.revision !== draft.revision || frame.contentDocument !== document
      || !isCanvasProjectionRevisionCurrent(document, revision) || !canWriteWorkspace()) {
      throw new Error("The source changed while capturing. Try again.");
    }
    const title = unlinkedTitle(source);
    const artifactId = await createHtmlArtifact(frame, contentSourceUrl(source.content), title, html);
    try {
      if (!canWriteWorkspace() || getDraftForCard(cardId)?.revision !== draft.revision || frame.contentDocument !== document) {
        throw new Error("The source changed while capturing. Try again.");
      }
      return batchCanvasChanges(() => {
        const iteration = addCanvasIteration(cardId, artifactId, { title, position, animateEntrance: !position });
        if (!iteration) throw new Error("The source frame is no longer available.");
        selectCard(iteration.id);
        return iteration;
      });
    } catch (error) {
      await removeHtmlArtifact(artifactId);
      throw error;
    }
  } finally {
    projectToAllReadyCards();
  }
}

/** Takes a frame off the canvas. A design or a flow stays on disk, and can be shown again from the sidebar. */
export function removeFrame(cardId: string, { undoable = true }: { undoable?: boolean } = {}): boolean {
  const card = getCanvasCards().find((candidate) => candidate.id === cardId);
  if (!card || !canRemoveCanvasCard(cardId) || isDraftLocked() || !canWriteWorkspace()) return false;
  const draftId = draftIdForContent(card.content);
  batchCanvasChanges(() => {
    removeCanvasCard(cardId, { undoable });
    if (undoable || iterationId(card.content)) return;
    if (!getCanvasCards().some((candidate) => draftIdForContent(candidate.content) === draftId)) discardDraftHistory(draftId);
  });
  return true;
}

/** Deletes a design's file, and with it its frame and its edits. There is no way back. */
export async function deleteDesign(artifactId: string): Promise<void> {
  if (isDraftLocked() || !canWriteWorkspace()) throw new Error("This workspace is unavailable while saving or open in another tab.");
  await removeHtmlArtifact(artifactId);
  dropDesign(artifactId);
  batchCanvasChanges(() => {
    for (const card of getCanvasCards()) if (iterationId(card.content) === artifactId) removeCanvasCard(card.id);
    forgetDraft(targetKey(htmlTarget(artifactId)));
  });
}
