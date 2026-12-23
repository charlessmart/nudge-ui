import { forEachChild, jsxMemberName, parseModule, type SyntaxNode } from "./ast.ts";

/** One JSX element in a file, with enough of its surroundings to recognise it in the next version of that file. */
export interface JsxSite {
  /** `line:column` of the tag name, as written into `data-src`. */
  readonly position: string;
  readonly owner: string;
  readonly tag: string;
  readonly opening: string;
  readonly content: string;
  readonly subtree: string;
  readonly parent: JsxSite | null;
  readonly children: JsxSite[];
}

/** An element that left its file moves to a position on this line: no element is ever there, so its edits cannot land on another one. */
export const LOST_LINE = 0;

const MAX_LOST_PER_FILE = 500;

/** Null when the file does not parse, which happens on most half-finished saves. */
export function jsxSites(code: string): JsxSite[] | null {
  const program = parseModule(code);
  if (!program) return null;
  const sites: JsxSite[] = [];
  const text = (start: number, end: number): string => code.slice(start, end)
    .replace(/\s+/g, " ").replace(/> /g, ">").replace(/ </g, "<").trim();
  const visit = (node: SyntaxNode, parent: JsxSite | null, owner: string): void => {
    let site = parent;
    let scope = owner;
    const id = node.id as { name?: string } | null | undefined;
    if (id?.name && (node.type === "FunctionDeclaration" || node.type === "ClassDeclaration"
      || (node.type === "VariableDeclarator" && /^[A-Z]/.test(id.name)))) scope = id.name;
    if (node.type === "JSXElement") {
      const opening = node.openingElement as SyntaxNode;
      const closing = node.closingElement as SyntaxNode | null;
      const { line, column } = ((opening.name as SyntaxNode).loc as { start: { line: number; column: number } }).start;
      site = {
        position: `${line}:${column + 1}`,
        owner: scope,
        tag: jsxMemberName(opening.name) ?? "?",
        opening: text(opening.start as number, opening.end as number),
        content: closing ? text(opening.end as number, closing.start as number) : "",
        subtree: text(node.start as number, node.end as number),
        parent,
        children: [],
      };
      parent?.children.push(site);
      sites.push(site);
    }
    forEachChild(node, (child) => visit(child, site, scope));
  };
  visit(program, null, "");
  return sites;
}

type SiteKey = (site: JsxSite) => string | null;

function groupSites(sites: readonly JsxSite[], key: SiteKey): Map<string, JsxSite[]> {
  const groups = new Map<string, JsxSite[]>();
  for (const site of sites) {
    const value = key(site);
    if (value === null) continue;
    const group = groups.get(value);
    if (group) group.push(site);
    else groups.set(value, [site]);
  }
  return groups;
}

/**
 * Pairs the elements of two versions of a file, from the strongest evidence to the weakest.
 * An element with more than one possible match stays unpaired.
 */
export function pairSites(before: readonly JsxSite[], after: readonly JsxSite[]): Map<JsxSite, JsxSite> {
  const pairs = new Map<JsxSite, JsxSite>();
  const back = new Map<JsxSite, JsxSite>();
  const pair = (from: JsxSite, to: JsxSite): void => {
    if (pairs.has(from) || back.has(to)) return;
    pairs.set(from, to);
    back.set(to, from);
  };
  const pairSubtree = (from: JsxSite, to: JsxSite): void => {
    pair(from, to);
    from.children.forEach((child, index) => { if (to.children[index]) pairSubtree(child, to.children[index]); });
  };
  const freeOld = (sites: readonly JsxSite[]) => sites.filter((site) => !pairs.has(site));
  const freeNew = (sites: readonly JsxSite[]) => sites.filter((site) => !back.has(site));
  const pairUnique = (from: readonly JsxSite[], to: readonly JsxSite[], key: SiteKey, apply = pair): void => {
    const next = groupSites(to, key);
    for (const [value, group] of groupSites(from, key)) {
      const match = next.get(value);
      if (group.length === 1 && match?.length === 1) apply(group[0]!, match[0]!);
    }
  };

  const pairIdentical = (from: readonly JsxSite[], to: readonly JsxSite[]): void => {
    const next = groupSites(freeNew(to), (site) => site.subtree);
    for (const [subtree, group] of groupSites(freeOld(from), (site) => site.subtree)) {
      const match = next.get(subtree);
      if (match?.length === group.length) group.forEach((site, index) => pairSubtree(site, match[index]!));
    }
  };
  /** Names the nearest paired neighbours on both sides, by their position in the new file. */
  const gap = (sites: readonly JsxSite[], site: JsxSite, partner: (site: JsxSite) => JsxSite | undefined): string => {
    const index = sites.indexOf(site);
    const positions = [sites.slice(0, index).reverse(), sites.slice(index + 1)]
      .map((side) => side.map(partner).find((match) => match !== undefined)?.position ?? "");
    return positions.join("|");
  };

  /** Compares the children of a paired parent, or the outermost elements of one component. */
  const pairSiblings = (from: readonly JsxSite[], to: readonly JsxSite[]): void => {
    if (freeOld(from).length === 0) return;
    pairIdentical(from, to);
    // One level deeper on either side, for siblings that were wrapped or unwrapped together.
    pairIdentical(from, freeNew(to).flatMap((site) => site.children));
    pairIdentical(freeOld(from).flatMap((site) => site.children), to);
    pairUnique(freeOld(from), freeNew(to), (site) => site.content || null);
    // What is left was rewritten. It is the same element only if no other candidate sits between the same neighbours.
    for (const field of ["opening", "tag"] as const) {
      const oldGaps = new Map(freeOld(from).map((site) => [site, gap(from, site, (other) => pairs.get(other))]));
      const newGaps = new Map(freeNew(to).map((site) => [site, gap(to, site, (other) => back.has(other) ? other : undefined)]));
      pairUnique([...oldGaps.keys()], [...newGaps.keys()], (site) => `${oldGaps.get(site) ?? newGaps.get(site)}|${site[field]}`);
    }
  };

  pairUnique(before, after, (site) => `${site.owner}|${site.subtree}`, pairSubtree);
  pairUnique(freeOld(before), freeNew(after), (site) => site.subtree, pairSubtree);
  const oldRoots = groupSites(before.filter((site) => !site.parent), (site) => site.owner);
  const newRoots = groupSites(after.filter((site) => !site.parent), (site) => site.owner);
  for (let size = -1; size !== pairs.size;) {
    size = pairs.size;
    for (const [owner, roots] of oldRoots) pairSiblings(roots, newRoots.get(owner) ?? []);
    // Pairs found on the way are visited too, so this walks down the whole tree.
    for (const [from, to] of pairs) pairSiblings(from.children, to.children);
    pairUnique(before, after, (site) => site.opening.includes(" ") ? `${site.owner}|${site.opening}` : null);
  }
  // A copy pasted next to its original leaves two candidates; the one that did not move is the original.
  const inPlace = new Map(freeNew(after).map((site) => [`${site.position}|${site.subtree}`, site]));
  for (const site of freeOld(before)) {
    const same = inPlace.get(`${site.position}|${site.subtree}`);
    if (same) pairSubtree(site, same);
  }
  return pairs;
}

interface TrackedFile {
  readonly code: string;
  readonly lost: readonly { readonly site: JsxSite; readonly position: string }[];
}

export interface SiteTracker {
  /** Records the version of a file that open pages were built from. */
  seed(file: string, code: string): void;
  /** Returns where each position went. A file that does not parse moves nothing and is compared again on the next save. */
  update(file: string, code: string): Map<string, string>;
}

export function createSiteTracker(): SiteTracker {
  const files = new Map<string, TrackedFile>();
  // Lost positions are stored with the edits, so they must not repeat after a restart.
  let nextLost = Date.now();
  return {
    seed(file, code) {
      if (!files.has(file)) files.set(file, { code, lost: [] });
    },
    update(file, code) {
      const moves = new Map<string, string>();
      const tracked = files.get(file);
      const after = tracked?.code === code ? null : jsxSites(code);
      if (!after) return moves;
      const before = tracked ? jsxSites(tracked.code) : null;
      if (!before) {
        files.set(file, { code, lost: tracked?.lost ?? [] });
        return moves;
      }
      const pairs = pairSites(before, after);
      const taken = new Set(pairs.values());
      const free = groupSites(after.filter((site) => !taken.has(site)), (site) => site.subtree);
      const waiting = groupSites((tracked?.lost ?? []).map(({ site }) => site), (site) => site.subtree);
      const lost: { site: JsxSite; position: string }[] = [];
      for (const entry of tracked?.lost ?? []) {
        const returned = free.get(entry.site.subtree);
        if (returned?.length === 1 && waiting.get(entry.site.subtree)?.length === 1) moves.set(entry.position, returned[0]!.position);
        else lost.push(entry);
      }
      for (const site of before) {
        const to = pairs.get(site);
        const position = to?.position ?? `${LOST_LINE}:${nextLost++}`;
        if (!to) lost.push({ site, position });
        if (position !== site.position) moves.set(site.position, position);
      }
      files.set(file, { code, lost: lost.slice(-MAX_LOST_PER_FILE) });
      return moves;
    },
  };
}
