import { rmSync } from "node:fs";
import { basename } from "node:path";

export default function cleanupFixture() {
  const root = process.env.NUDGE_UI_STANDALONE_E2E_ROOT;
  if (root && basename(root).startsWith("nudge-ui-standalone-e2e-")) {
    rmSync(root, { recursive: true, force: true });
  }
}
