import {
  HTML_ARTIFACT_SHORT_ID_LENGTH,
  HTML_ARTIFACT_SLUG_MAX_LENGTH,
} from "../../transport/artifacts.ts";

const FALLBACK_SLUG = "frame";

export function artifactTitleSlug(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, HTML_ARTIFACT_SLUG_MAX_LENGTH)
    .replace(/-+$/g, "");
  return slug || FALLBACK_SLUG;
}

/** Not `randomUUID`: browsers leave it out on plain http, as when the dev server runs on another machine. */
export function shortArtifactId(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(HTML_ARTIFACT_SHORT_ID_LENGTH / 2));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function createArtifactId(title: string, suffix = shortArtifactId()): string {
  return `${artifactTitleSlug(title)}-${suffix}`;
}
