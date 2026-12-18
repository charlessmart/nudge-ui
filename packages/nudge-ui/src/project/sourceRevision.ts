import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";

const IGNORED_SEGMENTS = new Set([".nudge", "node_modules", ".git", "dist", "build", ".next", ".astro", "coverage", "test-results"]);

export interface SourceRevision {
  value(): string;
  observe(path: string): boolean;
  bump(): void;
}

export function createSourceRevision(root: () => string | undefined): SourceRevision {
  const boot = randomUUID().slice(0, 8);
  let count = 0;
  return {
    value: () => `${boot}:${count}`,
    observe(path) {
      const base = root();
      if (base) {
        // Watchers report canonical or as-configured paths depending on the host, so either spelling of the root counts.
        const fromRoot = [base, canonical(base)].map((candidate) => relative(candidate, path)).find(inside);
        if (fromRoot === undefined) return false;
        const segments = fromRoot.split(sep);
        if (segments.some((segment) => IGNORED_SEGMENTS.has(segment))) return false;
        if (segments[0] === "nudge" && segments[1] === "flows") return false;
      }
      count += 1;
      return true;
    },
    bump() { count += 1; },
  };
}

function inside(fromRoot: string): boolean {
  return fromRoot !== "" && fromRoot !== ".." && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot);
}

function canonical(path: string): string {
  try { return realpathSync(path); } catch { return path; }
}

interface Watcher {
  on(event: "all", listener: (event: string, path: string) => void): void;
}

export function watchSourceRevision(watcher: Watcher | undefined, revision: SourceRevision): void {
  watcher?.on("all", (event, path) => {
    if (event === "add" || event === "change" || event === "unlink") revision.observe(path);
  });
}
