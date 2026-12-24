import { normalizeUrl, normalizedUrlKey } from "../canvas/normalizeUrl.ts";
import type { ChangeRecord } from "../changes/types.ts";
import type { StructuralChange } from "../changes/structuralTypes.ts";
import { isHtmlArtifactId } from "../../transport/artifacts.ts";
import { NUDGE_UI_ARTIFACTS_PATH, NUDGE_UI_COMPONENTS_PATH } from "../../transport/routes.ts";

export interface DraftContents {
  readonly changes: readonly ChangeRecord[];
  readonly structuralChanges: readonly StructuralChange[];
}

/** One shared draft for every live page: the same code renders at many URLs, and a source edit changes all of them. */
export interface ApplicationTarget {
  readonly kind: "application";
}

export interface HtmlTarget {
  readonly kind: "html";
  readonly artifactId: string;
  readonly path: string;
}

/** One shared draft for every component sheet frame; its source-site styles also project into live app frames. */
export interface ComponentsTarget {
  readonly kind: "components";
}

export type DraftTarget = ApplicationTarget | HtmlTarget | ComponentsTarget;

/** A draft's ID is its target key, so every live frame edits one draft, and so does every frame of one iteration. */
export interface Draft {
  readonly id: string;
  readonly target: DraftTarget;
  readonly revision: number;
  readonly contents: DraftContents;
}

export interface DraftSnapshot {
  readonly projectId: string;
  readonly drafts: readonly Draft[];
}

export function applicationTarget(): ApplicationTarget {
  return { kind: "application" };
}

/** Names a live page without its hash, its query order or Nudge's own switch. */
export function pageRoute(url: string = window.location.href): string {
  const page = new URL(url, window.location.href);
  page.searchParams.delete("nudge-ui");
  page.searchParams.sort();
  return normalizedUrlKey(normalizeUrl(page.href)!);
}

export function htmlTarget(artifactId: string): HtmlTarget {
  return { kind: "html", artifactId, path: `.nudge/artifacts/${artifactId}/document.html` };
}

export function artifactIdFromUrl(url: string): string | null {
  const path = new URL(url, window.location.href).pathname;
  const prefix = `${NUDGE_UI_ARTIFACTS_PATH}/`;
  if (!path.startsWith(prefix)) return null;
  const id = path.slice(prefix.length).split("/")[0];
  return isHtmlArtifactId(id) ? id : null;
}

export function componentsTarget(): ComponentsTarget {
  return { kind: "components" };
}

/** By its ending: Next serves the sheet under the app's `basePath`. */
export function isComponentsUrl(url: string): boolean {
  return new URL(url, window.location.href).pathname.replace(/\/$/, "").endsWith(NUDGE_UI_COMPONENTS_PATH);
}

export function documentTarget(url: string): DraftTarget {
  if (isComponentsUrl(url)) return componentsTarget();
  const artifactId = artifactIdFromUrl(url);
  return artifactId ? htmlTarget(artifactId) : applicationTarget();
}

export function targetKey(target: DraftTarget): string {
  return target.kind === "html" ? `html:${target.artifactId}` : target.kind;
}

export function targetFromKey(key: string): DraftTarget | null {
  if (key === "components") return componentsTarget();
  if (key === "application") return applicationTarget();
  return key.startsWith("html:") ? htmlTarget(key.slice("html:".length)) : null;
}

export function isDraftTarget(value: unknown): value is DraftTarget {
  if (!value || typeof value !== "object") return false;
  const target = value as Record<string, unknown>;
  if (target.kind === "application") return target.route === undefined || pageOfOldTarget(value) !== null;
  if (target.kind === "components") return true;
  return target.kind === "html" && isHtmlArtifactId(target.artifactId)
    && target.path === `.nudge/artifacts/${target.artifactId}/document.html`;
}

/** Live drafts used to be stored one per page, with the page's route in the target. */
export function pageOfOldTarget(target: unknown): string | null {
  const { kind, route } = target as { kind?: unknown; route?: unknown };
  if (kind !== "application" || typeof route !== "string") return null;
  try { return pageRoute(route) === route ? route : null; } catch { return null; }
}
