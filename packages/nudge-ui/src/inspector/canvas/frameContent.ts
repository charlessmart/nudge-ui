import { applicationTarget, componentsTarget, htmlTarget, pageRoute, type DraftTarget } from "../drafts/model.ts";
import { artifactDocumentUrl } from "../iterations/client.ts";
import { isHtmlArtifactId } from "../../transport/artifacts.ts";
import type { FlowScenario, FlowStep } from "../../transport/flows.ts";
import { NUDGE_UI_COMPONENTS_PATH } from "../../transport/routes.ts";
import { SHEET_GROUP_PARAMETER, sheetHash } from "../../componentSheet/group.ts";

export interface FlowStateBinding {
  readonly flowId: string;
  readonly stateId: string;
  readonly flowTitle: string;
  readonly label: string;
  readonly tag?: string;
  readonly route: string;
  readonly expectRoute?: string;
  readonly scenario: FlowScenario;
  readonly steps: readonly FlowStep[];
}

export type FrameContent =
  | { kind: "route"; url: string; navigationUrl?: string; flowState?: FlowStateBinding }
  | { kind: "iteration"; artifactId: string; sourceUrl: string }
  | { kind: "component"; groupId: string; name: string; members: readonly string[] };

type ComponentContent = Extract<FrameContent, { kind: "component" }>;

/** The components are in the hash, which has room for a whole library and can change without a reload. */
export function componentSheetUrl({ groupId, name, members }: ComponentContent): string {
  return `${window.location.origin}${NUDGE_UI_COMPONENTS_PATH}?${SHEET_GROUP_PARAMETER}=${encodeURIComponent(groupId)}${sheetHash({ name, members })}`;
}

export function contentSourceUrl(content: FrameContent | undefined): string {
  if (!content) return "";
  if (content.kind === "route") return content.url;
  return content.kind === "component" ? componentSheetUrl(content) : content.sourceUrl;
}

export function iterationId(content: FrameContent | undefined): string | undefined {
  return content?.kind === "iteration" ? content.artifactId : undefined;
}

export function contentNavigationUrl(content: FrameContent): string | undefined {
  return content.kind === "route" ? content.navigationUrl : undefined;
}

export function contentDocumentUrl(content: FrameContent): string {
  if (content.kind === "component") return componentSheetUrl(content);
  return content.kind === "route" ? content.navigationUrl ?? content.url : artifactDocumentUrl(content.artifactId);
}

export function contentEditTarget(content: FrameContent): DraftTarget {
  if (content.kind === "component") return componentsTarget();
  return content.kind === "route" ? applicationTarget() : htmlTarget(content.artifactId);
}

export function getLinkedFrameIds(
  frames: readonly { id: string; content: FrameContent }[],
  activeId: string | null,
): readonly string[] {
  const active = frames.find((frame) => frame.id === activeId);
  if (active?.content.kind !== "route") return [];
  const route = pageRoute(active.content.url);
  if (active.content.flowState) return [];
  const matching = frames.filter((frame) => frame.content.kind === "route" && !frame.content.flowState
    && pageRoute(frame.content.url) === route);
  return matching.length > 1 ? matching.map((frame) => frame.id) : [];
}

export function isFrameContent(value: unknown, origin: string): value is FrameContent {
  if (!value || typeof value !== "object") return false;
  const content = value as Record<string, unknown>;
  if (content.kind === "component") {
    return typeof content.groupId === "string" && content.groupId.length > 0 && content.groupId.length <= 512
      && typeof content.name === "string"
      && Array.isArray(content.members) && content.members.every((member) => typeof member === "string");
  }
  const url = content.kind === "route" ? content.url : content.sourceUrl;
  if (typeof url !== "string") return false;
  try { if (new URL(url).origin !== origin) return false; } catch { return false; }
  if (content.kind === "iteration") return isHtmlArtifactId(content.artifactId);
  if (content.flowState !== undefined && !isFlowStateBinding(content.flowState)) return false;
  return content.kind === "route" && content.navigationUrl === undefined;
}

function isFlowStateBinding(value: unknown): value is FlowStateBinding {
  if (!value || typeof value !== "object") return false;
  const binding = value as Record<string, unknown>;
  return typeof binding.flowId === "string" && typeof binding.stateId === "string"
    && typeof binding.flowTitle === "string" && typeof binding.label === "string"
    && typeof binding.route === "string" && Array.isArray(binding.steps)
    && typeof binding.scenario === "object" && binding.scenario !== null;
}

export function flowStateOf(content: FrameContent | undefined): FlowStateBinding | undefined {
  return content?.kind === "route" ? content.flowState : undefined;
}

export function flowRouteUrl(binding: FlowStateBinding): string {
  return new URL(binding.route, window.location.origin).href;
}

export function contentStartUrl(content: FrameContent): string {
  const flow = flowStateOf(content);
  return flow ? flowRouteUrl(flow) : contentSourceUrl(content);
}

export function flowStateRevision(binding: FlowStateBinding | undefined): string | null {
  return binding ? JSON.stringify([binding.route, binding.expectRoute, binding.scenario, binding.steps]) : null;
}
