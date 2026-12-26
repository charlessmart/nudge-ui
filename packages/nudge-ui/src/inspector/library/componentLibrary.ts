import type { ComponentContract } from "../componentSemantics/types.ts";
import { sheetVariantCount } from "../../componentSheet/model.ts";

export interface LibraryComponent {
  readonly componentId: string;
  readonly name: string;
  readonly source: string;
  readonly variantCount: number;
  readonly hidden: boolean;
  /** Components only used inside this one, such as `DialogFooter` for `Dialog`. */
  readonly parts: readonly LibraryComponent[];
}

export interface LibraryGroup {
  readonly id: string;
  readonly label: string;
  readonly kind: LibraryGroupKind;
  readonly components: readonly LibraryComponent[];
}

export type LibraryGroupKind = "project" | "page" | "package";

/** The user's own calls, which outrank every guess about what renders UI. Keys are component ids. */
export interface LibraryVisibility {
  readonly hidden?: readonly string[];
  readonly shown?: readonly string[];
}

export interface LibraryOptions {
  readonly query?: string;
  readonly includeWrappers?: boolean;
  readonly visibility?: LibraryVisibility;
}

const KIND_ORDER: Record<LibraryGroupKind, number> = { project: 0, page: 1, package: 2 };

export function groupLibraryComponents(contracts: readonly ComponentContract[], options: LibraryOptions = {}): LibraryGroup[] {
  const needle = (options.query ?? "").trim().toLowerCase();
  const groups = new Map<string, { kind: LibraryGroupKind; label: string; components: LibraryComponent[] }>();
  const listed = libraryComponents(contracts, options.visibility).filter((component) => options.includeWrappers || !component.hidden);
  for (const family of foldParts(listed)) {
    const component = needle ? matchFamily(family, needle) : family;
    if (!component) continue;
    const kind = groupKind(component.source);
    const label = groupLabel(component.source);
    const key = `${kind}:${label}`;
    const group = groups.get(key) ?? { kind, label, components: [] };
    group.components.push(component);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map(({ kind, label, components }) => ({ id: label, label, kind, components: components.sort(byName) }))
    .sort((left, right) => KIND_ORDER[left.kind] - KIND_ORDER[right.kind] || left.label.localeCompare(right.label));
}

export function hiddenLibraryComponents(contracts: readonly ComponentContract[], visibility?: LibraryVisibility): LibraryComponent[] {
  return foldParts(libraryComponents(contracts, visibility).filter((component) => component.hidden)).sort(byName);
}

/** Search results in reading order: components that match themselves, then those listed only for a matching part. */
export function searchResults(groups: readonly LibraryGroup[], query: string): LibraryComponent[] {
  const needle = query.trim().toLowerCase();
  return groups.flatMap((group) => group.components).sort((left, right) =>
    Number(matchesName(right, needle)) - Number(matchesName(left, needle)) || byName(left, right));
}

export function matchesName(component: Pick<LibraryComponent, "name">, query: string): boolean {
  return component.name.toLowerCase().includes(query.trim().toLowerCase());
}

const byName = (left: LibraryComponent, right: LibraryComponent): number => left.name.localeCompare(right.name);

function matchFamily(family: LibraryComponent, needle: string): LibraryComponent | null {
  if (matchesName(family, needle)) return family;
  const parts = family.parts.filter((part) => matchesName(part, needle));
  return parts.length > 0 ? { ...family, parts } : null;
}

function libraryComponents(contracts: readonly ComponentContract[], visibility?: LibraryVisibility): LibraryComponent[] {
  const unique = [...new Map(libraryContracts(contracts).map((contract) => [contract.componentId, contract])).values()];
  const owners = partOwners(unique);
  const ownersInUse = new Set(unique.filter((contract) => !isWrapper(contract)).map((contract) => owners.get(contract)));
  return unique.map((contract) => {
    const owner = owners.get(contract);
    const hidden = userVisibility(contract, visibility)
      // Hiding a component takes its parts along.
      ?? ((owner && userVisibility(owner, visibility)) === true
        // A component whose parts render UI is more than a wrapper, whatever its own markup looks like.
        || (isWrapper(contract) && !ownersInUse.has(contract)));
    return { componentId: contract.componentId, name: contract.name, source: contract.file, variantCount: sheetVariantCount(contract), hidden, parts: [] };
  });
}

function foldParts(components: readonly LibraryComponent[]): LibraryComponent[] {
  const owners = partOwners(components.map((component) => ({ name: component.name, file: component.source, component })));
  const parts = new Map<LibraryComponent, LibraryComponent[]>();
  const heads: LibraryComponent[] = [];
  for (const [{ component }, owner] of owners) {
    if (!owner) heads.push(component);
    else parts.set(owner.component, [...(parts.get(owner.component) ?? []), component]);
  }
  return heads.map((head) => ({ ...head, parts: (parts.get(head) ?? []).sort(byName) }));
}

type Declaration = Pick<ComponentContract, "name" | "file">;

/**
 * Best effort, from how the source is laid out. `DialogFooter` is a part of the `Dialog` declared in the
 * same file, and anything in a `dialog/` folder is a part of the `Dialog` that folder is named after.
 * Package modules are left flat, since one specifier can export unrelated components that share a prefix,
 * as icon sets do.
 */
function partOwners<T extends Declaration>(components: readonly T[]): Map<T, T | undefined> {
  const byFile = new Map<string, T[]>();
  const folderOwners = new Map<string, T>();
  for (const component of components) {
    if (isPackageComponent(component)) continue;
    const siblings = byFile.get(component.file);
    if (siblings) siblings.push(component);
    else byFile.set(component.file, [component]);
    const folder = ownFolder(component);
    if (folder && !folderOwners.has(folder)) folderOwners.set(folder, component);
  }
  for (const siblings of byFile.values()) siblings.sort((left, right) => left.name.length - right.name.length);

  const directOwner = (component: T): T | undefined => {
    const folder = ownFolder(component);
    const namesFolder = folder !== undefined && folderOwners.get(folder) === component;
    const sameFile = namesFolder ? undefined : byFile.get(component.file)?.find((owner) => isPrefixedBy(component.name, owner.name));
    if (sameFile) return sameFile;
    return enclosingFolders(component.file)
      .map((enclosing) => folderOwners.get(enclosing))
      .find((owner) => owner !== undefined && owner !== component);
  };
  return new Map(components.map((component) => {
    let owner = isPackageComponent(component) ? undefined : directOwner(component);
    // One level deep: a part of a part belongs to the outermost component.
    for (let next = owner; next; next = directOwner(next)) owner = next;
    return [component, owner];
  }));
}

function isPrefixedBy(name: string, prefix: string): boolean {
  return name.startsWith(prefix) && /^[A-Z0-9]/.test(name.slice(prefix.length));
}

/** The folder a component gives its name to: `modal/` for `Modal` in `modal/index.tsx` or `modal/modal.tsx`. */
function ownFolder(component: Declaration): string | undefined {
  // An app's root and its providers sit beside the whole app, not beside their own parts.
  if (component.name === "App" || MANIFEST_WRAPPER_NAME.test(component.name) || groupKind(component.file) !== "project") return undefined;
  const { folder } = splitFile(component.file);
  return isFolderEntry(component.file) && plainName(baseName(folder)) === plainName(component.name) ? folder : undefined;
}

/** Folders whose component may own this file, nearest first. */
function enclosingFolders(file: string): string[] {
  const { folder } = splitFile(file);
  const folders = isFolderEntry(file) ? [folder, parentFolder(folder)] : [folder];
  return folders.map((candidate) => PARTS_FOLDER.test(baseName(candidate)) ? parentFolder(candidate) : candidate);
}

/** `footer/index.tsx` and `footer/footer.tsx` stand for the folder itself. */
function isFolderEntry(file: string): boolean {
  const { folder, stem } = splitFile(file);
  return stem === "index" || plainName(stem) === plainName(baseName(folder));
}

const PARTS_FOLDER = /^(?:components|parts|sub-?components)$/i;

function splitFile(file: string): { folder: string; stem: string } {
  return { folder: parentFolder(file), stem: baseName(file).replace(SOURCE_FILE, "") };
}

const parentFolder = (path: string): string => path.split("/").slice(0, -1).join("/");
const baseName = (path: string): string => path.split("/").at(-1) ?? "";
const plainName = (name: string): string => name.replace(/[-_]/g, "").toLowerCase();

// A package manifest has no types to inspect, so its wrappers are known by name only.
const MANIFEST_WRAPPER_NAME = /(?:Provider|Context|Portal|Boundary)$/;

export function isWrapper(contract: ComponentContract): boolean {
  return contract.role === "wrapper"
    || (contract.provenance === "package-manifest" && MANIFEST_WRAPPER_NAME.test(contract.name));
}

/** The user's own call, or undefined while detection decides. */
function userVisibility(contract: ComponentContract, visibility?: LibraryVisibility): boolean | undefined {
  if (visibility?.hidden?.includes(contract.componentId)) return true;
  if (visibility?.shown?.includes(contract.componentId)) return false;
  return undefined;
}

function libraryContracts(contracts: readonly ComponentContract[]): ComponentContract[] {
  return contracts.filter((contract) => !FRAMEWORK_MODULES.has(contract.file));
}

const FRAMEWORK_MODULES = new Set(["react", "react-dom"]);
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/;
const APP_ROUTE_FILE = /(?:^|\/)app\/(?:.*\/)?(?:page|layout|template|loading|error|global-error|not-found|default)\.[cm]?[jt]sx?$/;
const ROUTER_FOLDER = /(?:^|\/)(?:pages|routes)\//;

/** Installed from a package rather than authored here: its contract names a module specifier, not a source file. */
export function isPackageComponent(contract: Pick<ComponentContract, "file">): boolean {
  return !SOURCE_FILE.test(contract.file);
}

function groupKind(file: string): LibraryGroupKind {
  if (isPackageComponent({ file })) return "package";
  return APP_ROUTE_FILE.test(file) || ROUTER_FOLDER.test(file) ? "page" : "project";
}

function groupLabel(file: string): string {
  if (isPackageComponent({ file })) return file;
  const folder = file.split("/").slice(0, -1).join("/");
  return folder || "Project";
}

export interface LibraryFolder {
  readonly id: string;
  readonly label: string;
  readonly count: number;
  readonly folders: readonly LibraryFolder[];
  readonly components: readonly LibraryComponent[];
}

interface MutableFolder {
  id: string;
  label: string;
  folders: Map<string, MutableFolder>;
  components: LibraryComponent[];
}

function finishFolder(folder: MutableFolder): LibraryFolder {
  let folders = [...folder.folders.values()].map(finishFolder);
  const components = [...folder.components];
  folders = folders.filter((child) => {
    if (child.folders.length > 0 || child.components.length !== 1) return true;
    components.push(child.components[0]!);
    return false;
  });
  if (components.length === 0 && folders.length === 1) {
    const [only] = folders;
    return { ...only!, label: `${folder.label}/${only!.label}` };
  }
  folders.sort((left, right) => left.label.localeCompare(right.label));
  components.sort((left, right) => left.name.localeCompare(right.name));
  const count = components.length + folders.reduce((total, child) => total + child.count, 0);
  return { id: folder.id, label: folder.label, count, folders, components };
}

/** Folder tree with single-child chains and single-component folders collapsed; page folder ids are prefixed with `page:`. */
export function buildProjectTree(groups: readonly LibraryGroup[], kind: "project" | "page" = "project"): LibraryFolder[] {
  const idPrefix = kind === "page" ? "page:" : "";
  const root: MutableFolder = { id: idPrefix, label: "", folders: new Map(), components: [] };
  for (const group of groups) {
    if (group.kind !== kind) continue;
    let folder = root;
    for (const segment of group.label === "Project" ? [] : group.label.split("/")) {
      let child = folder.folders.get(segment);
      if (!child) {
        child = { id: folder.id === idPrefix ? `${idPrefix}${segment}` : `${folder.id}/${segment}`, label: segment, folders: new Map(), components: [] };
        folder.folders.set(segment, child);
      }
      folder = child;
    }
    folder.components.push(...group.components);
  }
  const finished = finishFolder(root);
  if (finished.label.startsWith("/")) return [{ ...finished, label: finished.label.slice(1) }];
  return finished.components.length > 0
    ? [...finished.folders, { id: idPrefix, label: "Project", count: finished.components.length, folders: [], components: finished.components }]
    : [...finished.folders];
}
