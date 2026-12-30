import { describe, expect, it } from "vitest";
import {
  createNudgeUiClientManifest,
  parseNudgeUiClientManifest,
  type NudgeUiClientManifest,
} from "../inspector/clientManifest.ts";
import { NUDGE_UI_MANIFEST_VERSION, NUDGE_UI_ROUTE_PREFIX } from "../transport/index.ts";
import { createStandaloneRuntimeManifest } from "./static/manifest.ts";
import { buildManifest } from "./next/manifest.ts";

interface HostCase {
  readonly name: string;
  readonly build: () => NudgeUiClientManifest;
}

const HOSTS: readonly HostCase[] = [
  {
    name: "static-html",
    build: () => createStandaloneRuntimeManifest("static-html:conformance"),
  },
  {
    name: "nextjs-react",
    build: () => buildManifest({ root: "/tmp/nudge-ui-conformance" }),
  },
];

describe("client manifest conformance", () => {
  it.each(HOSTS)("$name publishes a parseable envelope", ({ build }) => {
    const manifest = build();
    expect(manifest.version).toBe(NUDGE_UI_MANIFEST_VERSION);
    expect(Number.isInteger(manifest.revision)).toBe(true);
    expect(manifest.revision).toBeGreaterThanOrEqual(0);
    expect(parseNudgeUiClientManifest(manifest)).not.toBeNull();
  });

  it.each(HOSTS)("$name listens for reloads on Nudge's own route", ({ build }) => {
    expect(build().reload?.endpoint.startsWith(NUDGE_UI_ROUTE_PREFIX)).toBe(true);
  });

  it("round-trips through the untrusted parser", () => {
    for (const { build } of HOSTS) {
      const manifest = build();
      expect(parseNudgeUiClientManifest(manifest)).toMatchObject({
        version: NUDGE_UI_MANIFEST_VERSION,
        revision: manifest.revision,
        runtime: { host: manifest.runtime.host },
      });
    }
  });

  it("rejects an envelope from a different version", () => {
    const manifest = createStandaloneRuntimeManifest("static-html:conformance");
    expect(parseNudgeUiClientManifest({ ...manifest, version: manifest.version + 1 })).toBeNull();
  });

  it("omits optional capabilities rather than publishing empty objects", () => {
    const runtime = createStandaloneRuntimeManifest("static-html:conformance").runtime;
    const manifest = createNudgeUiClientManifest({ runtime });
    expect(manifest.revision).toBe(0);
    expect("reload" in manifest).toBe(false);
    expect("document" in manifest).toBe(false);
    expect("agentBridge" in manifest).toBe(false);
    expect("inspectAutomatedBrowsers" in manifest).toBe(false);
  });
});
