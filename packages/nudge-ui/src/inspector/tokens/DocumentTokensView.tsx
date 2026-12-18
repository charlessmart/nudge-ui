import type { ReactElement } from "react";
import { useBrowserCssInspection } from "../inspection/useBrowserCssInspection.ts";
import { getBrowserCssInspection } from "../inspection/browserCssInspectionRegistry.ts";
import { useSelectedElement } from "../selection/selectionStore.ts";
import { useFocusedCardId, useSelectedCardId } from "../canvas/canvasStore.ts";
import { getRegisteredFrames } from "../canvas/projection.ts";
import { TokensPanel } from "./TokensPanel.tsx";

export function DocumentTokensView(): ReactElement {
  const selectedElement = useSelectedElement();
  const selectedCardId = useSelectedCardId();
  const focusedCardId = useFocusedCardId();
  const activeFrame = getRegisteredFrames().get(selectedCardId ?? focusedCardId ?? "");
  const activeDocument = selectedElement?.domElement.ownerDocument ?? activeFrame?.contentDocument ?? document;
  const tokenInspection = useBrowserCssInspection(null, "base", {
    includeDocumentTokens: true,
    session: getBrowserCssInspection(activeDocument),
  });
  return (
    <section className="document-tokens" data-test="document-tokens">
      <TokensPanel rows={tokenInspection.documentTokens?.tokens ?? []} />
    </section>
  );
}
