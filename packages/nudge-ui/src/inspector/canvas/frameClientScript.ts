const CLIENT_SCRIPT = "script[data-nudge-ui-client]";

/** A page that arrives without Nudge's script, such as the plain error page of the app's server, gets the editor's. */
export function ensureFrameClient(page: Document | null | undefined): void {
  const own = document.querySelector<HTMLScriptElement>(CLIENT_SCRIPT);
  if (!own?.src || !page || page.URL === "about:blank" || page.querySelector(CLIENT_SCRIPT)) return;
  // Not a clone: a copy of a script that has run does not run.
  const script = page.createElement("script");
  for (const { name, value } of own.attributes) script.setAttribute(name, value);
  script.src = own.src;
  page.body?.append(script);
}
