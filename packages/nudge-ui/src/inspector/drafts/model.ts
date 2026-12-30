import { normalizeUrl, normalizedUrlKey } from "../canvas/normalizeUrl.ts";
import type { ChangeRecord } from "../changes/types.ts";
import type { StructuralChange } from "../changes/structuralTypes.ts";
import { isHtmlArtifactId } from "../../transport/artifacts.ts";
import { componentOfSheet, NUDGE_UI_ARTIFACTS_PATH, NUDGE_UI_COMPONENTS_PATH } from "../../transport/routes.ts";

export interface DraftContents {
  readonly changes: readonly ChangeRecord[];
  readonly structuralChanges: readonly StructuralChange[];
}

/**
 * One shared draft for every live page and every component: the same code renders at many URLs, and a source edit changes
 * all of them.
 */
export interface ApplicationTarget {
  readonly kind: "application";
}

export interface HtmlTarget {
  readonly kind: "html";
  readonly artifactId: string;
  readonly path: string;
}

export type DraftTarget = ApplicationTarget | HtmlTarget;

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

/** Names a live page without its hash, its query order or Nudge's own switch. Every component is a page of its own. */
export function pageRoute(url: string = window.location.href): string {
  const page = new URL(url, window.location.href);
  const component = isComponentsUrl(page.href) ? componentOfSheet(page) : null;
  if (component !== null) page.search = `?component=${encodeURIComponent(component)}`;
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

/** By its ending: Next serves the sheet under the app's `basePath`. */
export function isComponentsUrl(url: string): boolean {
  return new URL(url, window.location.href).pathname.replace(/\/$/, "").endsWith(NUDGE_UI_COMPONENTS_PATH);
}

export function documentTarget(url: string): DraftTarget {
  const artifactId = artifactIdFromUrl(url);
  return artifactId ? htmlTarget(artifactId) : applicationTarget();
}

export function targetKey(target: DraftTarget): string {
  return target.kind === "html" ? `html:${target.artifactId}` : target.kind;
}

export function targetFromKey(key: string): DraftTarget | null {
  if (key === "application") return applicationTarget();
  return key.startsWith("html:") ? htmlTarget(key.slice("html:".length)) : null;
}

export function isDraftTarget(value: unknown): value is DraftTarget {
  if (!value || typeof value !== "object") return false;
  const target = value as Record<string, unknown>;
  if (target.kind === "application") return target.route === undefined || pageOfOldTarget(value) !== null;
  return target.kind === "html" && isHtmlArtifactId(target.artifactId)
    && target.path === `.nudge/artifacts/${target.artifactId}/document.html`;
}

/** Live drafts used to be stored one per page, with the page's route in the target. */
export function pageOfOldTarget(target: unknown): string | null {
  const { kind, route } = target as { kind?: unknown; route?: unknown };
  if (kind !== "application" || typeof route !== "string") return null;
  try { return pageRoute(route) === route ? route : null; } catch { return null; }
}
