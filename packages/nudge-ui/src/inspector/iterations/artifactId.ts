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

export function shortArtifactId(): string {
  return globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, HTML_ARTIFACT_SHORT_ID_LENGTH);
}

export function createArtifactId(title: string, suffix = shortArtifactId()): string {
  return `${artifactTitleSlug(title)}-${suffix}`;
}
