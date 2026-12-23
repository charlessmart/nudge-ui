import { scheduleAutoSave } from "../canvas/sessionStore.ts";
import { relocateComments } from "../comments/store.ts";
import { filesIn, type SourceMoves } from "../drafts/relocate.ts";
import { getActiveDraftChanges, getDraftCode, relocateDrafts, takeDraftCode } from "../drafts/store.ts";
import { relocateClipboardHandoff } from "../prompt/clipboardHandoff.ts";
import type { ShownCode } from "../runtime/codeVersions.ts";
import type { SourceMarks } from "../runtime/sourceMarks.ts";

/** Everything that names a place in the code goes along with it. */
export function followMoves(moves: SourceMoves): void {
  relocateClipboardHandoff(moves);
  relocateDrafts(moves);
  relocateComments(moves);
}

/** A page shows these versions of the code. */
export function followCode(shown: readonly ShownCode[]): void {
  if (shown.length === 0) return;
  const moves = takeDraftCode(shown);
  if (moves) followMoves(moves);
  scheduleAutoSave();
}

/** The code of the files that the edits are in, for those where nobody has noted yet which version that is about. */
export function newlyEditedCode(marks: SourceMarks): ShownCode[] {
  const known = getDraftCode();
  return marks.shown([...filesIn(getActiveDraftChanges())].filter((path) => !known.has(path)));
}
