# ADR-0055: Drafts follow same-document navigation

Date: 2026-12-05
Status: Proposed
Supersedes: ADR-0030 only where it says that navigating a frame always
switches it to the destination page's draft and that no frame-to-draft
association is stored

## Context

ADR-0030 derives a route frame's draft from its normalized URL, query
included, and switches drafts whenever the frame reports a new URL. Renderers
report a URL both when a new document loads and when the app changes its URL
without one: `history.pushState`, `replaceState`, `popstate` and `hashchange`.

Single-page apps change their URL as they change state. Selecting a voice
writes a query parameter; submitting a prompt moves from
`/prototypes/voicegen` to `/prototypes/voicegen/generate/session-…`. The
document, and usually the edited component, stay. Under ADR-0030 the frame
switches to the new URL's empty draft at that moment, so the projected
preview disappears and the Changes list empties. To the person editing, the
edit is lost, and it happens on almost every interaction in such apps. The
extension's page surface takes the same path.

Keying drafts by path without the query would not help with path changes, and
copying edits onto each URL a frame passes through would duplicate intent
across drafts, so a handoff, reconciliation or undo on one copy would leave
the others behind.

## Decision

A route frame keeps the draft its document was editing while the app
navigates within that document.

- When a renderer reports a same-document URL change and the frame's draft has
  pending edits, the frame records that draft's page as its `editUrl` and keeps
  editing it at the new URL. Projection, the Changes list, undo, sketches,
  comments and handoff all follow the draft, so nothing changes on screen.
- Navigating back to the draft's own page, or a same-document navigation while
  the draft is empty, drops `editUrl`; the frame then uses its URL's own draft
  as before.
- A newly loaded document at the same URL, as after a reload, keeps `editUrl`,
  so a reload restores the preview. A new document at any other URL, and any
  navigation the inspector starts (address bar, links opened as frames,
  revealing a draft), drops it: a different document is a different page.
- `editUrl` is stored with the frame in the session, and linked breakpoints
  copy it, so frames showing one view share one draft.
- Handoff verification accepts a document whose frame edits the sent draft and
  whose current URL is the one its frame last reported.

Prompts still name the draft's page, which is where the edits were made.

## Consequences

- Edits survive in-app state changes. Edits to a component that also renders
  on the destination keep previewing there, which matches source: the source
  edit would change both.
- A frame can show a URL whose own draft it is not editing. If the destination
  already has pending edits of its own and the frame arrives with pending
  edits, the frame keeps its current draft and the destination's edits show
  only in frames that load that URL directly.
- Elements that exist only on the destination are edited into the origin
  page's draft and handed off with it.

## Verification

- A query-only and a path change by `pushState` keep the edit projected, in a
  Canvas frame and on the page surface.
- Later edits and undo after the navigation stay on the same draft and do not
  navigate the frame.
- Navigating back drops `editUrl`; a reload of the new URL keeps it; loading
  another document drops it; a navigation with nothing pending switches drafts.
