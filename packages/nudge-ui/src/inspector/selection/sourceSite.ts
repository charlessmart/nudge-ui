import { escapeAttrValue } from "../projection/cssEscapes.ts";
import { isComponentsUrl } from "../drafts/model.ts";
import { DEFINITION_ATTRIBUTE } from "../../compiler/identityAttributes.ts";

const SOURCE_POSITION = /^(.+):\d+:\d+$/;

export function sourceSiteSelector(cid: string, src: string): string | null {
  if (!cid) return null;
  if (!src) return `[data-cid="${escapeAttrValue(cid)}"]`;
  // File:line alone would merge separate JSX elements on one formatted line into a single managed rule.
  return `[data-cid="${escapeAttrValue(cid)}"][data-src="${escapeAttrValue(src)}"]`;
}

const COMPONENT_SITE = ':is([data-src="';

/** A place in the code of a component, wherever the component is used. */
export function componentSiteSelector(src: string): string {
  const site = escapeAttrValue(src);
  return `${COMPONENT_SITE}${site}"], [${DEFINITION_ATTRIBUTE}="${site}"])`;
}

export function isComponentSiteSelector(selector: string): boolean {
  return selector.startsWith(COMPONENT_SITE);
}

const PLAIN_SITE = /^\[data-cid="(?:[^"\\]|\\.)*"\]\[data-src="((?:[^"\\]|\\.)*)"\]/;

/** Edits to components were saved with the selector of a single place, and widened on the way to a page. */
export function widenToComponentSite(selector: string): string {
  return selector.replace(PLAIN_SITE, (_site, src: string) => `${COMPONENT_SITE}${src}"], [${DEFINITION_ATTRIBUTE}="${src}"])`);
}

/** Whether a page shows a component by itself, so that an edit there is one to the component. */
export function isComponentSheet(doc: Document): boolean {
  return doc.location !== null && isComponentsUrl(doc.location.href);
}

export function relocateSourceSite(
  doc: Document,
  site: { readonly cid: string; readonly src: string },
  matches: (element: HTMLElement) => boolean,
): { cid: string; src: string } | null {
  const file = SOURCE_POSITION.exec(site.src)?.[1];
  const exact = sourceSiteSelector(site.cid, site.src);
  if (!file || !exact) return null;
  try {
    if (doc.querySelector(exact)) return null;
    const sites = new Set<string>();
    const sameFile = `[data-cid="${escapeAttrValue(site.cid)}"][data-src^="${escapeAttrValue(`${file}:`)}"]`;
    for (const element of doc.querySelectorAll<HTMLElement>(sameFile)) {
      const src = element.getAttribute("data-src") ?? "";
      if (SOURCE_POSITION.exec(src)?.[1] === file && matches(element)) sites.add(src);
    }
    const [src] = sites;
    return sites.size === 1 && src ? { cid: site.cid, src } : null;
  } catch {
    return null;
  }
}
