import { isComponentTrail, type ComponentStep } from "../changes/editModel.ts";
import type { RuntimeElementEvidence } from "../changes/types.ts";
import type { DraftContents } from "../drafts/model.ts";
import { structuralRefs } from "../changes/wrapperIdentity.ts";
import {
  boundRuntimeEvidence,
  isRuntimeGeneratedSource,
  normalizeRuntimeTag,
  normalizeRuntimeText,
  RUNTIME_ELEMENT_CID_PREFIX,
  runtimeDomPath,
  sourceMarkOf,
} from "./staticHtmlRuntimeIdentity.ts";
import { kinship, readComponentTrail } from "./componentTrail.ts";
import { domPathResemblance, sameElementId } from "./domPathResemblance.ts";

export interface RuntimeIdentityClaim {
  readonly cid: string;
  readonly src: string | null;
  readonly tagName: string;
  readonly text: string | null;
  readonly props: string | null;
  readonly ariaLabel: string | null;
  readonly domPath: string | null;
  readonly elementId: string | null;
  readonly trail: readonly ComponentStep[] | null;
}

interface ClaimState {
  claims: Map<string, RuntimeIdentityClaim>;
  refreshed: Map<string, RuntimeIdentityClaim>;
  observer: MutationObserver | null;
  queued: boolean;
}

const states = new WeakMap<Document, ClaimState>();
const MIN_HASHED_CLASS_RESEMBLANCE = 0.5;

function isGeneratedCid(cid: string | null | undefined): cid is string {
  return typeof cid === "string" && cid.startsWith(RUNTIME_ELEMENT_CID_PREFIX);
}

/** Generated values contain no characters that selector escaping rewrites. */
function generatedSourceFromSelector(selector: string): string | null {
  const match = /\[data-src="([^"\\]*)"\]/.exec(selector);
  return match && isRuntimeGeneratedSource(match[1]) ? match[1]! : null;
}

function claimFromEvidence(cid: string, src: string | null, evidence: RuntimeElementEvidence): RuntimeIdentityClaim {
  return {
    cid,
    src,
    tagName: evidence.tagName,
    text: evidence.text,
    props: evidence.props,
    ariaLabel: evidence.ariaLabel,
    domPath: evidence.domPath ?? null,
    elementId: evidence.elementId ?? null,
    trail: evidence.trail ?? null,
  };
}

export function collectRuntimeIdentityClaims({ changes, structuralChanges }: DraftContents): RuntimeIdentityClaim[] {
  const claims = new Map<string, RuntimeIdentityClaim>();
  // The page still renders the text from before an inline text edit, so a text edit's original text wins over evidence captured after the preview.
  const originalText = new Map<string, string | null>();
  for (const change of changes) {
    if (change.kind === "text-content") {
      const { sourceSite, beforeText } = change.target;
      if (isGeneratedCid(sourceSite.cid)) originalText.set(sourceSite.cid, normalizeRuntimeText(beforeText));
      if (!isGeneratedCid(sourceSite.cid) || claims.has(sourceSite.cid)) continue;
      claims.set(sourceSite.cid, {
        cid: sourceSite.cid,
        src: sourceSite.src || null,
        tagName: change.target.tagName ?? "",
        text: null,
        props: change.target.props,
        ariaLabel: change.target.ariaLabel,
        domPath: change.target.domPath ?? null,
        elementId: change.target.elementId ?? null,
        trail: change.target.trail ?? null,
      });
      continue;
    }
    if (change.kind !== undefined && change.kind !== "element") continue;
    if (!isGeneratedCid(change.cid) || !change.runtimeEvidence || claims.has(change.cid)) continue;
    claims.set(change.cid, claimFromEvidence(change.cid, generatedSourceFromSelector(change.selector), change.runtimeEvidence));
  }
  for (const change of structuralChanges) {
    for (const { sourceSite, locator } of structuralRefs(change)) {
      if (!isGeneratedCid(sourceSite.cid) || claims.has(sourceSite.cid)) continue;
      claims.set(sourceSite.cid, {
        cid: sourceSite.cid,
        src: isRuntimeGeneratedSource(sourceSite.src) ? sourceSite.src : null,
        tagName: locator.tagName ?? "",
        text: locator.text,
        props: boundRuntimeEvidence(locator.props),
        ariaLabel: boundRuntimeEvidence(locator.ariaLabel ?? null),
        domPath: locator.domPath ?? null,
        elementId: locator.elementId ?? null,
        trail: locator.trail ?? null,
      });
    }
  }
  return [...claims.values()].map((claim) => (
    originalText.has(claim.cid) ? { ...claim, text: originalText.get(claim.cid)! } : claim
  ));
}

function hasStableMatch(element: HTMLElement, claim: RuntimeIdentityClaim): boolean {
  return normalizeRuntimeTag(element.tagName) === claim.tagName
    && sameElementId(boundRuntimeEvidence(element.id || null), claim.elementId)
    && boundRuntimeEvidence(element.getAttribute("aria-label")) === claim.ariaLabel
    && boundRuntimeEvidence(element.getAttribute("data-cprops")) === claim.props;
}

type Rank = readonly number[];

function hasText(element: HTMLElement, { text }: RuntimeIdentityClaim): boolean {
  return normalizeRuntimeText(element.textContent) === text;
}

function resemblanceTo({ domPath }: RuntimeIdentityClaim, element: HTMLElement, depth?: number): number | null {
  const resemblance = domPath === null ? null : domPathResemblance(domPath, element, depth);
  return resemblance !== null && resemblance >= MIN_HASHED_CLASS_RESEMBLANCE ? resemblance : null;
}

function rankByLooks(element: HTMLElement, claim: RuntimeIdentityClaim): Rank | null {
  const resemblance = resemblanceTo(claim, element);
  return resemblance === null ? null : [hasText(element, claim) ? 1 : 0, resemblance];
}

/** The same code of the same component. `alone` when nothing else on the page is that. */
function rankByCode(element: HTMLElement, claim: RuntimeIdentityClaim, alone: boolean): Rank | null {
  const { trail } = claim;
  const related = trail && kinship(trail, element);
  if (!related) return null;
  const sameText = hasText(element, claim);
  // Only what the component itself draws, because the markup around it can be that of another page.
  const resemblance = resemblanceTo(claim, element, trail[0]!.path.split(">").length);
  const samePlace = related.instances === trail.length && (sameText || resemblance !== null);
  // A component such as a button is everywhere, so in another place it takes more than that to be the same one.
  const sameUse = sameText && (alone || related.code > 1);
  return samePlace || sameUse ? [related.code, related.instances, sameText ? 1 : 0, resemblance ?? 0] : null;
}

/** More than one when nothing sets them apart. */
function highestRanked(
  candidates: readonly HTMLElement[],
  evidence: readonly RuntimeIdentityClaim[],
  rank: (element: HTMLElement, facts: RuntimeIdentityClaim) => Rank | null,
): readonly HTMLElement[] {
  let best: HTMLElement[] = [];
  let bestRank: Rank | null = null;
  for (const element of candidates) {
    let elementRank: Rank | null = null;
    for (const facts of evidence) {
      const next = rank(element, facts);
      if (next && (!elementRank || compareRanks(next, elementRank) > 0)) elementRank = next;
    }
    if (!elementRank) continue;
    const order = bestRank ? compareRanks(elementRank, bestRank) : 1;
    if (order > 0) {
      best = [element];
      bestRank = elementRank;
    } else if (order === 0) {
      best.push(element);
    }
  }
  return best;
}

/** Prefer the single rendered candidate; responsive layouts can keep hidden copies of the same markup. */
function onlyRendered(tied: readonly HTMLElement[]): HTMLElement | null {
  const rendered = tied.filter((element) => element.getClientRects().length > 0);
  return rendered.length === 1 ? rendered[0]! : null;
}

/**
 * Never claims an element with authored or another claim's identity; exact evidence wins, then what React knows about its
 * code, then its looks; ties stay pending. A mark that Nudge found itself gives way: the edit was made before it, or without it.
 */
function findClaimedElement(doc: Document, evidence: readonly RuntimeIdentityClaim[], claimed: ReadonlySet<string>): HTMLElement | null {
  const claim = evidence[0]!;
  if (!claim.tagName) return null;
  let elements: HTMLElement[];
  try {
    elements = Array.from(doc.getElementsByTagName(claim.tagName)) as HTMLElement[];
  } catch {
    return null;
  }
  const candidates = elements.filter((element) => {
    const cid = element.getAttribute("data-cid");
    if (cid !== null && !sourceMarkOf(element) && (!isGeneratedCid(cid) || claimed.has(cid))) return false;
    return hasStableMatch(element, claim);
  });
  for (const facts of evidence) {
    const exact = candidates.filter((element) => (facts.domPath === null || runtimeDomPath(element) === facts.domPath)
      && hasText(element, facts));
    if (exact.length === 1) return exact[0]!;
    if (exact.length > 1) {
      const rendered = onlyRendered(exact);
      if (rendered) return rendered;
    }
  }
  const sameCode = candidates.filter((element) => evidence.some(({ trail }) => trail && kinship(trail, element)));
  const related = highestRanked(sameCode, evidence, (element, facts) => rankByCode(element, facts, sameCode.length === 1));
  const best = related.length > 0 ? related : highestRanked(candidates, evidence, rankByLooks);
  return best.length > 1 ? onlyRendered(best) : best[0] ?? null;
}

function compareRanks(a: Rank, b: Rank): number {
  const index = a.findIndex((value, place) => value !== b[place]);
  return index < 0 ? 0 : a[index]! - b[index]!;
}

function hasIdentity(doc: Document, cid: string): boolean {
  for (const element of Array.from(doc.querySelectorAll("[data-cid]"))) {
    if (element.getAttribute("data-cid") === cid) return true;
  }
  return false;
}

function attachClaims(doc: Document, state: ClaimState): void {
  const claimed = new Set(state.claims.keys());
  for (const claim of state.claims.values()) {
    if (hasIdentity(doc, claim.cid)) continue;
    const refreshed = state.refreshed.get(claim.cid);
    const element = findClaimedElement(doc, refreshed ? [claim, refreshed] : [claim], claimed);
    if (!element) continue;
    element.setAttribute("data-cid", claim.cid);
    if (claim.src !== null) element.setAttribute("data-src", claim.src);
    state.refreshed.set(claim.cid, {
      ...claim, text: normalizeRuntimeText(element.textContent), domPath: runtimeDomPath(element), trail: readComponentTrail(element),
    });
  }
}

function observe(doc: Document, state: ClaimState): void {
  if (state.observer || state.claims.size === 0) return;
  const Observer = doc.defaultView?.MutationObserver;
  if (!Observer || !doc.documentElement) return;
  // Attaching only writes to an element that lacks the identity, so hydration and route changes cannot feed the observer its own writes.
  state.observer = new Observer(() => {
    if (state.queued) return;
    state.queued = true;
    queueMicrotask(() => {
      if (states.get(doc) !== state) return;
      state.queued = false;
      attachClaims(doc, state);
    });
  });
  state.observer.observe(doc.documentElement, { childList: true, subtree: true });
}

export function applyRuntimeIdentityClaims(doc: Document, claims: readonly RuntimeIdentityClaim[]): void {
  if (claims.length === 0) {
    disposeRuntimeIdentityClaims(doc);
    return;
  }
  let state = states.get(doc);
  if (!state) {
    state = { claims: new Map(), refreshed: new Map(), observer: null, queued: false };
    states.set(doc, state);
  }
  const nextClaims = new Map(claims.map((claim) => [claim.cid, claim]));
  for (const cid of state.refreshed.keys()) {
    if (!nextClaims.has(cid)) state.refreshed.delete(cid);
  }
  state.claims = nextClaims;
  attachClaims(doc, state);
  observe(doc, state);
}

/** Whether an edit looks for its element by this id. */
export function isClaimedIdentity(doc: Document, cid: string | null): boolean {
  return cid !== null && (states.get(doc)?.claims.has(cid) ?? false);
}

export function disposeRuntimeIdentityClaims(doc: Document): void {
  states.get(doc)?.observer?.disconnect();
  states.delete(doc);
}

export function isRuntimeIdentityClaim(value: unknown): value is RuntimeIdentityClaim {
  if (!value || typeof value !== "object") return false;
  const claim = value as Record<string, unknown>;
  const nullableString = (field: unknown) => field === null || typeof field === "string";
  return typeof claim.cid === "string" && isGeneratedCid(claim.cid)
    && (claim.src === null || (typeof claim.src === "string" && isRuntimeGeneratedSource(claim.src)))
    && typeof claim.tagName === "string"
    && nullableString(claim.text)
    && nullableString(claim.props)
    && nullableString(claim.ariaLabel)
    && nullableString(claim.domPath)
    && nullableString(claim.elementId)
    && (claim.trail === null || isComponentTrail(claim.trail));
}
