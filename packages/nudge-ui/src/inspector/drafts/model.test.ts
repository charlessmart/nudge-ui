// @vitest-environment jsdom
import { expect, it } from "vitest";
import { artifactIdFromUrl, documentTarget, htmlTarget, isComponentsUrl, pageRoute } from "./model.ts";

it("edits components and pages in one draft, and tells the components apart", () => {
  const sheet = `${window.location.origin}/docs/__nudge_ui__/components`;
  expect(isComponentsUrl(sheet)).toBe(true);
  expect(documentTarget(`${sheet}#src%2FButton%23Button`)).toEqual(documentTarget(`${window.location.origin}/about`));
  expect(pageRoute(`${sheet}#src%2FButton%23Button`)).toBe(pageRoute(`${sheet}?component=src%2FButton%23Button`));
  expect(pageRoute(`${sheet}#src%2FButton%23Button`)).not.toBe(pageRoute(`${sheet}#src%2FCard%23Card`));
});

it("recognizes legacy and readable artifact URLs", () => {
  const legacy = "550e8400-e29b-41d4-a716-446655440000";
  const slugged = "landing-page-one-4f3c2a1e";

  expect(artifactIdFromUrl(`${window.location.origin}/__nudge_ui__/artifacts/${legacy}/preview`)).toBe(legacy);
  expect(artifactIdFromUrl(`${window.location.origin}/__nudge_ui__/artifacts/${slugged}/preview`)).toBe(slugged);
  expect(documentTarget(`${window.location.origin}/__nudge_ui__/artifacts/${slugged}/preview`)).toEqual(htmlTarget(slugged));
  expect(artifactIdFromUrl(`${window.location.origin}/__nudge_ui__/artifacts/not%2Fsafe/preview`)).toBeNull();
});
