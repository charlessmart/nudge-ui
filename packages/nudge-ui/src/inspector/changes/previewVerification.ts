import { changeKey } from "./model.ts";
import { verifyManagedStyleProjection } from "./managedStyleProjection.ts";
import { isPreviewableChange, type ChangeRecord, type PreviewableChangeRecord } from "./types.ts";
import { publishPreviewDiagnostic, type PreviewAttempt } from "./previewDiagnostics.ts";
import type { PreviewResult } from "../projection/managedStylesheet.ts";

export interface PreviewVerificationEffects {
  verify(
    change: PreviewableChangeRecord,
    target: HTMLElement | null,
    document: Document,
  ): PreviewResult | null;
  publish(attempt: PreviewAttempt, key: string, result: PreviewResult): void;
}

const defaultEffects: PreviewVerificationEffects = {
  verify: (change, target, document) => verifyManagedStyleProjection(change, target, document),
  publish: (attempt, key, result) => publishPreviewDiagnostic(attempt, key, result),
};

export interface PreviewVerificationRequest {
  readonly changes: readonly ChangeRecord[];
  readonly document: Document;
  readonly attempt: PreviewAttempt;
  readonly targetFor: (change: PreviewableChangeRecord) => HTMLElement | null;
  readonly isCurrent?: () => boolean;
  readonly retryAnimation?: (run: () => void) => void;
}

const SLICE_BUDGET_MS = 8;
/** A transition ends, but an animation can go on for ever. */
const ANIMATION_RETRIES = 10;

const pendingVerifications = new WeakMap<Document, () => void>();

/** Checks after the next paint, in short slices, because only the warnings in the panel wait for the answer. */
export function verifyPreviewChanges(
  request: PreviewVerificationRequest,
  effects: PreviewVerificationEffects = defaultEffects,
): void {
  pendingVerifications.get(request.document)?.();
  const steps = verificationSteps(request, effects);
  let timer: number | undefined;
  let frame: number | undefined;
  const runSlice = (): void => {
    if (request.isCurrent && !request.isCurrent()) {
      stop();
      return;
    }
    const started = performance.now();
    while (!steps.next().done) {
      if (performance.now() - started < SLICE_BUDGET_MS) continue;
      timer = window.setTimeout(runSlice, 0);
      return;
    }
    stop();
  };
  const stop = (): void => {
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    window.clearTimeout(timer);
    if (pendingVerifications.get(request.document) === stop) pendingVerifications.delete(request.document);
  };
  pendingVerifications.set(request.document, stop);
  // A hidden tab paints nothing and runs no animation frames.
  if (document.hidden) timer = window.setTimeout(runSlice, 0);
  else frame = window.requestAnimationFrame(() => { timer = window.setTimeout(runSlice, 0); });
}

export function verifyPreviewChangesNow(
  request: PreviewVerificationRequest,
  effects: PreviewVerificationEffects = defaultEffects,
): void {
  const steps = verificationSteps(request, effects);
  while (!steps.next().done);
}

function* verificationSteps(
  request: PreviewVerificationRequest,
  effects: PreviewVerificationEffects,
): Generator<void, void> {
  for (const change of request.changes) {
    if (!isPreviewableChange(change)) continue;
    const result = effects.verify(change, request.targetFor(change), request.document);
    if (result) {
      effects.publish(request.attempt, changeKey(change), result);
      if (isAnimating(result)) scheduleSettledRetry(request, change, effects, ANIMATION_RETRIES);
    }
    yield;
  }
}

function isAnimating(result: PreviewResult): boolean {
  return result.status === "conflict" && result.reason === "animation";
}

function scheduleSettledRetry(
  request: PreviewVerificationRequest,
  change: PreviewableChangeRecord,
  effects: PreviewVerificationEffects,
  retries: number,
): void {
  request.retryAnimation?.(() => {
    if (request.isCurrent && !request.isCurrent()) return;
    const result = effects.verify(change, request.targetFor(change), request.document);
    if (!result) return;
    effects.publish(request.attempt, changeKey(change), result);
    if (retries > 1 && isAnimating(result)) scheduleSettledRetry(request, change, effects, retries - 1);
  });
}
