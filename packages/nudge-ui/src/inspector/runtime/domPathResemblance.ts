import { runtimeDomPathElements, TEST_ID_ATTRIBUTES } from "./staticHtmlRuntimeIdentity.ts";

/** A hash-generated class name; CSS Modules and vanilla-extract keep an authored stem, atomic names are only a hash. */
type ClassEvidence = { readonly kind: "semantic"; readonly name: string } | { readonly kind: "hash"; readonly name: string };

const HASH_STEMS: readonly RegExp[] = [
  /^_(.+)_[a-z0-9]{5,}_\d+$/i,
  /^(.+?)__[a-z0-9_-]{5,}$/i,
  /^css-[a-z0-9]{5,}-(.+)$/i,
];
const PURE_HASHES: readonly RegExp[] = [
  /^[a-z]{1,4}-[a-z0-9]{5,}$/i,
  /^_?[a-z]?[a-z0-9]{5,}$/i,
];

function digits(name: string): number {
  return name.replace(/\D/g, "").length;
}

export function classEvidence(name: string): ClassEvidence {
  for (const pattern of HASH_STEMS) {
    const stem = pattern.exec(name)?.[1];
    // A BEM `block__element` has the same shape; only a hash adds digits beyond the stem's.
    if (stem && digits(name) > digits(stem)) return { kind: "semantic", name: stem };
  }
  if (digits(name) >= 2 && PURE_HASHES.some((pattern) => pattern.test(name))) return { kind: "hash", name };
  return { kind: "semantic", name };
}

/** React `useId` and headless UI ids change every mount (React 18 `:r1:`, 19 `«r1»`, 19.1+ `_r_1_`). */
function isGeneratedId(id: string): boolean {
  return /[:«»]/.test(id)
    || /_r_[a-z0-9]+_$/i.test(id)
    || /^(?:radix|headlessui|react-aria|mui|mantine)-/i.test(id);
}

export function sameElementId(a: string | null, b: string | null): boolean {
  return a === b || (a !== null && b !== null && isGeneratedId(a) && isGeneratedId(b));
}

interface Segment {
  readonly skeleton: string;
  readonly id: string | null;
  readonly classes: readonly string[];
}

const SEGMENT = /^([a-z0-9-]+)(#[^[.]+)?(\[[^\]]*\])?((?:\.[^.]+)*)$/i;

function parseSegment(text: string): Segment | null {
  const match = SEGMENT.exec(text);
  if (!match) return null;
  return {
    skeleton: `${match[1]}${match[3] ?? ""}`,
    id: match[2]?.slice(1) ?? null,
    classes: (match[4] ?? "").split(".").filter(Boolean),
  };
}

function liveSkeleton(element: Element): string {
  const testAttribute = TEST_ID_ATTRIBUTES.find((name) => element.hasAttribute(name));
  return element.localName + (testAttribute ? `[${testAttribute}="${element.getAttribute(testAttribute)}"]` : "");
}

/** With a depth, only that many elements count, from the one that the path is about upwards. */
export function domPathResemblance(recorded: string, element: Element, depth = Infinity): number | null {
  const truncated = recorded.startsWith("…");
  const parts = recorded.split(" > ");
  // A truncated path begins mid-segment, so that segment is not evidence.
  const parsed = (truncated ? parts.slice(1) : parts).map(parseSegment);
  const segments = parsed.filter((segment): segment is Segment => segment !== null);
  if (segments.length === 0 || segments.length !== parsed.length) return null;
  const live = runtimeDomPathElements(element);
  const compared = segments.slice(-depth);
  if (truncated || compared.length < segments.length ? live.length < compared.length : live.length !== segments.length) return null;
  const aligned = live.slice(live.length - compared.length);
  let hashes = 0;
  let kept = 0;
  for (const [index, segment] of compared.entries()) {
    const current = aligned[index]!;
    if (segment.skeleton !== liveSkeleton(current) || !sameElementId(segment.id, current.id || null)) return null;
    const liveClasses = Array.from(current.classList, classEvidence);
    for (const recordedClass of segment.classes.map(classEvidence)) {
      const present = liveClasses.some((candidate) => candidate.kind === recordedClass.kind && candidate.name === recordedClass.name);
      if (recordedClass.kind === "semantic") {
        if (!present) return null;
        continue;
      }
      hashes += 1;
      if (present) kept += 1;
    }
  }
  return hashes === 0 ? 1 : kept / hashes;
}
