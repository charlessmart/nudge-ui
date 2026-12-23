import {
  PROTOCOL_VERSION,
  getRendererIdentity,
  sendToParent,
  type ReplaceStylesMessage,
  type ProjectionAppliedMessage,
  type RenderedInstanceProjectionReportMessage,
  type StructuralProjectionReportMessage,
  type TextProjectionReportMessage,
} from "./frameProtocol.ts";
import { isComponentOverrideList } from "./frameProtocol.ts";
import { isNudgeUiDev } from "../runtime/devFlag.ts";
import { replaceComponentOverrideProjection } from "../componentSemantics/index.ts";
import { isRenderedInstanceOverride } from "../changes/editModel.ts";
import {
  applyRenderedInstanceProjection,
  getRenderedInstanceProjectionReports,
  subscribeRenderedInstanceDiagnostics,
} from "../projection/renderedInstance.ts";
import {
  applyStructuralProjection,
  getStructuralProjectionReports,
  isStructuralChange,
  subscribeStructuralDiagnostics,
} from "../projection/structuralProjection.ts";
import {
  applyTextContentProjection,
  getTextProjectionReports,
  subscribeTextProjectionDiagnostics,
} from "../projection/textProjection.ts";
import { isTextContentChangeListValue } from "../changes/types.ts";
import {
  applyDraftProjection,
  type DocumentProjectionAdapter,
  type SerializedManagedStyles,
  type DraftProjectionPlan,
} from "../projection/draftProjection.ts";
import { writeManagedStylesheet } from "../projection/managedStylesheet.ts";
import { afterCodeUpdate } from "./codeUpdate.ts";
import { applyRuntimeIdentityClaims, isRuntimeIdentityClaim } from "../runtime/runtimeIdentityClaims.ts";

const rendererDocumentProjectionAdapter: DocumentProjectionAdapter<SerializedManagedStyles> = {
  applyRuntimeIdentities: (claims) => {
    applyRuntimeIdentityClaims(document, claims);
  },
  applyStructural: (changes) => {
    applyStructuralProjection(document, changes);
  },
  applyRenderedInstances: (overrides) => {
    applyRenderedInstanceProjection(document, overrides);
  },
  applyText: (changes) => {
    applyTextContentProjection(document, changes);
  },
  applyComponents: replaceComponentOverrideProjection,
  applyManagedStyles: (styles) => {
    writeManagedStylesheet(document, styles.css);
  },
};

export function applyRendererProjection(plan: DraftProjectionPlan<SerializedManagedStyles>): void {
  applyDraftProjection(rendererDocumentProjectionAdapter, plan);
}

function projectionFromReplaceStylesMessage(
  msg: ReplaceStylesMessage,
): DraftProjectionPlan<SerializedManagedStyles> {
  return {
    sourceRevision: msg.revision,
    managedStyles: { css: msg.css },
    instanceOverrides: msg.instanceOverrides,
    structuralChanges: msg.structuralChanges,
    textContentChanges: msg.textContentChanges,
    componentOverrides: msg.componentOverrides,
    runtimeIdentities: msg.runtimeIdentities,
  };
}

let lastAppliedRevision = -1;
let lastStructuralReportRevision: number | null = null;
let lastRenderedInstanceReportRevision: number | null = null;
let lastTextProjectionReportRevision: number | null = null;
let stopStructuralDiagnostics: (() => void) | null = null;
let stopRenderedInstanceDiagnostics: (() => void) | null = null;
let stopTextProjectionDiagnostics: (() => void) | null = null;
let activeDiagnosticsOwner: object | null = null;
/** The newest projection for code this page does not show yet. Until it does, the previous one fits the page. */
let waiting: { msg: ReplaceStylesMessage; stop(): void } | null = null;

function stopWaiting(): void {
  waiting?.stop();
  waiting = null;
}

function stopProjectionDiagnostics(): void {
  stopStructuralDiagnostics?.();
  stopStructuralDiagnostics = null;
  stopRenderedInstanceDiagnostics?.();
  stopRenderedInstanceDiagnostics = null;
  stopTextProjectionDiagnostics?.();
  stopTextProjectionDiagnostics = null;
}

function sendStructuralProjectionReport(revision: number): void {
  const identity = getRendererIdentity();
  if (!identity) return;
  const msg: StructuralProjectionReportMessage = {
    type: "structural-projection-report",
    protocolVersion: PROTOCOL_VERSION,
    revision,
    reports: getStructuralProjectionReports(document).map((report) => ({ ...report })),
    ...identity,
  };
  sendToParent(msg);
}

function sendRenderedInstanceProjectionReport(revision: number): void {
  const identity = getRendererIdentity();
  if (!identity) return;
  const msg: RenderedInstanceProjectionReportMessage = {
    type: "rendered-instance-projection-report",
    protocolVersion: PROTOCOL_VERSION,
    revision,
    reports: getRenderedInstanceProjectionReports(document).map((report) => ({ ...report })),
    ...identity,
  };
  sendToParent(msg);
}

function sendTextProjectionReport(revision: number): void {
  const identity = getRendererIdentity();
  if (!identity) return;
  const msg: TextProjectionReportMessage = {
    type: "text-projection-report",
    protocolVersion: PROTOCOL_VERSION,
    revision,
    reports: getTextProjectionReports(document).map((report) => ({ ...report })),
    ...identity,
  };
  sendToParent(msg);
}

function sendProjectionApplied(revision: number): void {
  const identity = getRendererIdentity();
  if (!identity) return;
  const msg: ProjectionAppliedMessage = {
    type: "projection-applied",
    protocolVersion: PROTOCOL_VERSION,
    revision,
    ...identity,
  };
  sendToParent(msg);
}

export function startRendererProjectionDiagnostics(): () => void {
  if (!isNudgeUiDev() || activeDiagnosticsOwner) return () => undefined;

  lastAppliedRevision = -1;
  lastStructuralReportRevision = null;
  lastRenderedInstanceReportRevision = null;
  lastTextProjectionReportRevision = null;
  const owner = {};
  activeDiagnosticsOwner = owner;
  stopStructuralDiagnostics = subscribeStructuralDiagnostics(() => {
    if (lastStructuralReportRevision !== null) {
      sendStructuralProjectionReport(lastStructuralReportRevision);
    }
  });
  stopRenderedInstanceDiagnostics = subscribeRenderedInstanceDiagnostics(() => {
    if (lastRenderedInstanceReportRevision !== null) {
      sendRenderedInstanceProjectionReport(lastRenderedInstanceReportRevision);
    }
  });
  stopTextProjectionDiagnostics = subscribeTextProjectionDiagnostics(() => {
    if (lastTextProjectionReportRevision !== null) {
      sendTextProjectionReport(lastTextProjectionReportRevision);
    }
  });

  return () => {
    if (activeDiagnosticsOwner !== owner) return;
    activeDiagnosticsOwner = null;
    stopProjectionDiagnostics();
    stopWaiting();
    lastAppliedRevision = -1;
    lastStructuralReportRevision = null;
    lastRenderedInstanceReportRevision = null;
    lastTextProjectionReportRevision = null;
  };
}

export function getLastAppliedRevision(): number {
  return lastAppliedRevision;
}

export function resetRendererRevision(): void {
  activeDiagnosticsOwner = null;
  stopProjectionDiagnostics();
  stopWaiting();
  lastAppliedRevision = -1;
  lastStructuralReportRevision = null;
  lastRenderedInstanceReportRevision = null;
  lastTextProjectionReportRevision = null;
}

export interface ReplaceStylesValidation {
  valid: true;
  msg: ReplaceStylesMessage;
}

export interface ReplaceStylesRejection {
  valid: false;
  reason: string;
}

export type ReplaceStylesResult = ReplaceStylesValidation | ReplaceStylesRejection;

export function validateReplaceStyles(
  msg: unknown,
  projectId: string,
  workspaceId: string,
  cardId: string,
): ReplaceStylesResult {
  if (!msg || typeof msg !== "object") {
    return { valid: false, reason: "message is not an object" };
  }

  const m = msg as Record<string, unknown>;

  if (typeof m.protocolVersion !== "number" || m.protocolVersion !== PROTOCOL_VERSION) {
    return { valid: false, reason: "protocol version mismatch" };
  }

  if (m.type !== "replace-styles") {
    return { valid: false, reason: "not a replace-styles message" };
  }

  if (typeof m.projectId !== "string" || m.projectId !== projectId) {
    return { valid: false, reason: "project ID mismatch" };
  }

  if (typeof m.workspaceId !== "string" || m.workspaceId !== workspaceId) {
    return { valid: false, reason: "workspace ID mismatch" };
  }

  if (typeof m.cardId !== "string" || m.cardId !== cardId) {
    return { valid: false, reason: "card ID mismatch" };
  }

  if (typeof m.revision !== "number" || !Number.isSafeInteger(m.revision) || m.revision < 0) {
    return { valid: false, reason: "revision is not a non-negative safe integer" };
  }

  if (typeof m.css !== "string") {
    return { valid: false, reason: "css is not a string" };
  }

  if (!Array.isArray(m.instanceOverrides) || !m.instanceOverrides.every(isRenderedInstanceOverride)) {
    return { valid: false, reason: "instance overrides are invalid" };
  }

  if (!Array.isArray(m.structuralChanges) || !m.structuralChanges.every(isStructuralChange)) {
    return { valid: false, reason: "structural changes are invalid" };
  }

  if (!isTextContentChangeListValue(m.textContentChanges)) {
    return { valid: false, reason: "text content changes are invalid" };
  }

  if (m.runtimeIdentities !== undefined
    && (!Array.isArray(m.runtimeIdentities) || !m.runtimeIdentities.every(isRuntimeIdentityClaim))) {
    return { valid: false, reason: "runtime identities are invalid" };
  }

  if (!isComponentOverrideList(m.componentOverrides)) {
    return { valid: false, reason: "component overrides are invalid" };
  }

  if (m.sourceMoves !== undefined && (!Array.isArray(m.sourceMoves) || !m.sourceMoves.every(isSourceMove))) {
    return { valid: false, reason: "source moves are invalid" };
  }

  return { valid: true, msg: m as unknown as ReplaceStylesMessage };
}

function isSourceMove(value: unknown): value is [string, string] {
  return Array.isArray(value) && value.length === 2 && value.every((position) => typeof position === "string");
}

export function handleReplaceStyles(
  msg: ReplaceStylesMessage,
  projectId: string,
  workspaceId: string,
  cardId: string,
): boolean {
  if (!isNudgeUiDev()) return false;
  const validation = validateReplaceStyles(msg, projectId, workspaceId, cardId);
  if (!validation.valid) return false;

  if (msg.revision <= (waiting?.msg.revision ?? lastAppliedRevision)) return false;
  if (waiting) {
    waiting.msg = msg;
    return true;
  }
  const stop = msg.sourceMoves ? afterCodeUpdate(document, new Map(msg.sourceMoves), () => {
    const latest = waiting?.msg ?? msg;
    waiting = null;
    applyMessage(latest);
  }) : null;
  if (stop) waiting = { msg, stop };
  else applyMessage(msg);
  return true;
}

function applyMessage(msg: ReplaceStylesMessage): void {
  applyRendererProjection(projectionFromReplaceStylesMessage(msg));
  lastStructuralReportRevision = msg.revision;
  lastRenderedInstanceReportRevision = msg.revision;
  lastTextProjectionReportRevision = msg.revision;
  sendStructuralProjectionReport(msg.revision);
  sendRenderedInstanceProjectionReport(msg.revision);
  sendTextProjectionReport(msg.revision);

  lastAppliedRevision = msg.revision;
  sendProjectionApplied(msg.revision);
}
