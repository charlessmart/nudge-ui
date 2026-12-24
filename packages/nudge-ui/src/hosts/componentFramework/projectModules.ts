import { readFileSync, statSync } from "node:fs";
import type { ProjectModules } from "../../compiler/index.ts";

/** Module ids that are not files, such as a bundler's virtual modules, count as missing. */
export function projectModulesOnDisk(
  host: Pick<ProjectModules, "resolve" | "isProjectSource" | "sourcePath">,
): ProjectModules {
  return {
    ...host,
    stamp(id) {
      try {
        const { mtimeMs, size } = statSync(id);
        return `${mtimeMs}:${size}`;
      } catch {
        return null;
      }
    },
    read(id) {
      try {
        return readFileSync(id, "utf8");
      } catch {
        return null;
      }
    },
  };
}
