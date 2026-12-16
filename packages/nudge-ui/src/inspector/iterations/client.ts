import type { CanvasFrame } from "../canvas/canvasFrame.ts";
import {
  isHtmlArtifactMetadata,
  isHtmlArtifactRevision,
  HTML_ITERATION_CONFLICT,
  type HtmlArtifactMetadata,
  type HtmlArtifactRevision,
} from "../../transport/artifacts.ts";
import { NUDGE_UI_ARTIFACTS_PATH } from "../../transport/routes.ts";
import { captureHtmlIteration } from "./capture.ts";
import { createArtifactId } from "./artifactId.ts";

export function artifactDocumentUrl(id: string): string {
  return `${NUDGE_UI_ARTIFACTS_PATH}/${id}/preview`;
}

export async function listHtmlArtifacts(): Promise<HtmlArtifactMetadata[]> {
  const response = await fetch(NUDGE_UI_ARTIFACTS_PATH, { cache: "no-store", signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("Unlinked frames could not be listed.");
  const value: unknown = await response.json();
  if (!Array.isArray(value)) throw new Error("Unlinked frames returned an invalid list.");
  return value.filter(isHtmlArtifactMetadata).slice(0, 200);
}

export async function readHtmlArtifactRevision(id: string): Promise<HtmlArtifactRevision> {
  const response = await fetch(`${NUDGE_UI_ARTIFACTS_PATH}/${id}/revision`, { cache: "no-store", signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("The unlinked frame could not be refreshed.");
  const revision: unknown = await response.json();
  if (!isHtmlArtifactRevision(revision)) throw new Error("The unlinked frame returned an invalid revision.");
  return revision;
}

export async function commitHtmlArtifact(id: string, expected: HtmlArtifactRevision, html?: string): Promise<HtmlArtifactRevision> {
  const response = await fetch(`${NUDGE_UI_ARTIFACTS_PATH}/${id}/commit`, {
    method: "POST",
    signal: AbortSignal.timeout(10000),
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ expected, ...(html === undefined ? {} : { html }) }),
  });
  if (response.status === 409) throw new Error(HTML_ITERATION_CONFLICT);
  if (!response.ok) throw new Error((await response.text()) || "The unlinked frame could not be saved.");
  const revision: unknown = await response.json();
  if (!isHtmlArtifactRevision(revision)) throw new Error("The unlinked frame returned an invalid revision.");
  return revision;
}

/** Artifacts this tab created for frames it places itself; the arrivals watcher leaves them alone. */
const createdHere = new Set<string>();

export function wasCreatedInThisTab(id: string): boolean {
  return createdHere.has(id);
}

export async function createHtmlArtifact(frame: CanvasFrame, sourceUrl: string, title: string, capturedHtml?: string): Promise<string> {
  const html = capturedHtml ?? await captureHtmlIteration(frame);
  let lastError = "The unlinked frame could not be saved.";
  // A short suffix makes an existing directory unlikely, but a retry keeps creation reliable.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const id = createArtifactId(title);
    // Recorded before the folder exists, so a listing read while the frame is being added never places it twice.
    createdHere.add(id);
    const response = await fetch(NUDGE_UI_ARTIFACTS_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id, html, sourceUrl, title,
        viewport: { width: frame.clientWidth, height: frame.clientHeight },
      }),
    });
    if (response.ok) return id;
    // A 409 means the folder is someone else's, such as an agent's page, which the arrivals watcher must still place.
    createdHere.delete(id);
    lastError = (await response.text()) || lastError;
    if (response.status !== 409) throw new Error(lastError);
  }
  throw new Error(lastError);
}

export async function removeHtmlArtifact(id: string): Promise<void> {
  const response = await fetch(`${NUDGE_UI_ARTIFACTS_PATH}/${id}`, { method: "DELETE", keepalive: true });
  if (!response.ok) throw new Error((await response.text()) || "The unlinked frame could not be removed.");
}
