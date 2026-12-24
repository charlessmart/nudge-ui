import type { Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

export interface ListFilesOptions {
  accepts(name: string): boolean;
  skipsDirectory(name: string, path: string): boolean;
  limit?: number;
}

/** Walks a directory in name order without blocking, following links. Unreadable directories are skipped. */
export async function listFiles(root: string, options: ListFilesOptions): Promise<string[]> {
  const files: string[] = [];
  const limit = options.limit ?? Number.POSITIVE_INFINITY;
  const visit = async (directory: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((left, right) => left.name < right.name ? -1 : 1)) {
      if (files.length >= limit) return;
      const path = join(directory, entry.name);
      const target = entry.isSymbolicLink() ? await stat(path).catch(() => null) : entry;
      if (target?.isDirectory()) {
        if (!options.skipsDirectory(entry.name, path)) await visit(path);
      } else if (target?.isFile() && options.accepts(entry.name)) {
        files.push(path);
      }
    }
  };
  await visit(root);
  return files;
}
