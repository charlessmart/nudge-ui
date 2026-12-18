import { posix } from "node:path";

export function stripModuleExtension(value: string): string {
  return value.replace(/\.(?:d\.)?[cm]?[jt]sx?$/, "");
}

/** Single component identity format (extensionless source#export) that identity and policy both match exactly. */
export function componentIdentity(moduleSource: string, exportName: string): string {
  return `${stripModuleExtension(moduleSource)}#${exportName}`;
}

/** Project-relative path; files outside root keep `../` so ids stay unique and machine paths never leak. */
export function relativePath(id: string, root?: string): string {
  if (root) {
    const rootPrefix = root.endsWith("/") ? root : `${root}/`;
    if (id.startsWith(rootPrefix)) return id.slice(rootPrefix.length);
    if (id.startsWith("/") && root.startsWith("/")) {
      const relativeId = posix.relative(root, id);
      if (relativeId && relativeId !== ".") return relativeId;
    }
  }
  return id.replace(/^\//, "");
}
