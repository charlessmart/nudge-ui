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
} from "./staticHtmlRuntimeIdentity.ts";
import { domPathResemblance, sameElementId } from "./domPathResemblance.ts";

/** Document-local identity that survives a reload only by re-attaching to the element whose rendered facts match. */
export interface RuntimeIdentityClaim {
  readonly cid: string;
  readonly src: string | null;
  readonly tagName: string;
  readonly text: string | null;
  readonly props: string | null;
  readonly ariaLabel: string | null;
  readonly domPath: string | null;
  readonly elementId: string | null;
}

interface ClaimState {
  claims: Map<string, RuntimeIdentityClaim>;
  /** What each claim's element looked like when it last attached, so later remounts are compared with recent facts. */
  refreshed: Map<string, RuntimeIdentityClaim>;
  observer: MutationObserver | null;
  queued: boolean;
}

const states = new WeakMap<Document, ClaimState>();
/** Share of a recorded path's hashed class names that must survive a remount. */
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
      });
    }
  }
  return [...claims.values()].map((claim) => (
    originalText.has(claim.cid) ? { ...claim, text: originalText.get(claim.cid)! } : claim
  ));
}

/** Facts an app keeps across a remount; text and hashed classes are compared with tolerance below. */
function hasStableMatch(element: HTMLElement, claim: RuntimeIdentityClaim): boolean {
  return normalizeRuntimeTag(element.tagName) === claim.tagName
    && sameElementId(boundRuntimeEvidence(element.id || null), claim.elementId)
    && boundRuntimeEvidence(element.getAttribute("aria-label")) === claim.ariaLabel
    && boundRuntimeEvidence(element.getAttribute("data-cprops")) === claim.props;
}

/** Higher ranks first: matching text, then how many hashed classes survived. Null when it cannot be the element. */
function rank(element: HTMLElement, claim: RuntimeIdentityClaim): readonly [number, number] | null {
  if (claim.domPath === null) return null;
  const resemblance = domPathResemblance(claim.domPath, element);
  if (resemblance === null || resemblance < MIN_HASHED_CLASS_RESEMBLANCE) return null;
  return [normalizeRuntimeText(element.textContent) === claim.text ? 1 : 0, resemblance];
}

/**
 * Of several equally good candidates, the one the page renders. A responsive layout often keeps a `display: none`
 * copy of the same markup, and the user only ever picked the copy on screen. Null when that still leaves a tie.
 */
function onlyRendered(tied: readonly HTMLElement[]): HTMLElement | null {
  const rendered = tied.filter((element) => element.getClientRects().length > 0);
  return rendered.length === 1 ? rendered[0]! : null;
}

/**
 * Never takes an element that holds authored identity or another claim's identity. Exact evidence wins; otherwise an
 * app that remounts the element with new text or new hashed classes still gets it back when one candidate ranks
 * strictly highest. A tie, as between list items, leaves the claim pending unless only one of them is rendered.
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
    if (cid !== null && (!isGeneratedCid(cid) || claimed.has(cid))) return false;
    return hasStableMatch(element, claim);
  });
  for (const facts of evidence) {
    const exact = candidates.filter((element) => (facts.domPath === null || runtimeDomPath(element) === facts.domPath)
      && normalizeRuntimeText(element.textContent) === facts.text);
    if (exact.length === 1) return exact[0]!;
    if (exact.length > 1) {
      const rendered = onlyRendered(exact);
      if (rendered) return rendered;
    }
  }
  let best: HTMLElement[] = [];
  let bestRank: readonly [number, number] | null = null;
  for (const element of candidates) {
    let elementRank: readonly [number, number] | null = null;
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
  return best.length > 1 ? onlyRendered(best) : best[0] ?? null;
}

function compareRanks(a: readonly [number, number], b: readonly [number, number]): number {
  return a[0] - b[0] || a[1] - b[1];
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
    state.refreshed.set(claim.cid, { ...claim, text: normalizeRuntimeText(element.textContent), domPath: runtimeDomPath(element) });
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

/** Unmatched claims stay pending; their edits simply do not apply. */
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

/** Stops reattachment for a document session, including queued work. */
export function disposeRuntimeIdentityClaims(doc: Document): void {
  states.get(doc)?.observer?.disconnect();
  states.delete(doc);
}

/** Runtime validation for claims received from another window. */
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
    && nullableString(claim.elementId);
}
