# ADR-0060: Deletes preview by hiding the element

Date: 2026-12-16
Status: Proposed

## Context

A structural delete previewed by replacing its element with a comment
placeholder. Once the page replaced the placeholder, the delete was reported
as overridden by React and never applied again. Under a host with hot reload
that is right: the agent's source change is what removes the element. On a page
the extension inspects, no source changes, and the application re-renders for
its own reasons.

Taking the element out of the page caused three failures on app.envato.com,
which keeps a `display: none` copy of each tile row for its mobile layout:

- On pages without source identity, the inspector tags elements at runtime and
  re-attaches a saved identity whose element is gone from the document. The
  deleted element was gone, so its identity went to the hidden copy, which has
  the same tag, text and DOM path. The next structural change replays every
  change, the delete then matched two elements and resolved ambiguous, and the
  deleted element came back. Every earlier delete on the page came back with
  it.
- After a reload or reopening the inspector, the two copies tied, so no move
  or delete applied at all.
- A subtree the application remounts loses its delete for good, as above.

A detached node also leaves the application's renderer reconciling against a
node that is no longer in its parent. A later insertion anchored on it throws.

## Decision

**A delete hides its element.** The element stays in the page with a
`data-nudge-ui-deleted` marker and an inline `display: none !important`,
written through the CSSOM. Inline `!important` outranks every page rule, and
CSSOM writes are allowed under a strict style CSP. Ending the preview removes
the marker and puts back the page's own inline `display`, unless the page has
written its own since.

**A hidden element is already removed for everything that reads the page's
structure.** Rendered-instance evidence and verification text leave out the
text of hidden descendants, the rendered-view key leaves out hidden elements,
the layer tree does not list them, a move never anchors on one, nudges and
wrap adjacency step over them, and move positions do not count them. This is
what the page looked like when deletes took elements out, so evidence captured
with deletes applied still matches the page once the agent makes them.

**A delete the page undid is applied again.** When its element leaves the
document, loses the marker or loses the inline declaration, the projection
replays, as it already does for unresolved changes. A remounted element that
resolves is hidden in turn; one that does not is reported missing. Deletes are
never reported as overridden. Only writes to hidden elements themselves are
watched for, by a per-element observer, so the page's other style writes cost
nothing.

**A tie between runtime-identity candidates goes to the one rendered.** When
evidence matches several elements equally and exactly one of them has a box,
the claim attaches to it. The user only ever picked an element on screen.

## Consequences

- A deleted element keeps its identity, so no lookalike can take it, and the
  application keeps every node it rendered.
- Deletes survive remounts, reloads and later structural changes on pages
  without source identity.
- After the agent removes the element under hot reload, the delete reports
  missing rather than overridden until handoff verification reconciles it.
- Page selectors that count siblings, such as `:nth-child` or `:empty`, still
  see a hidden element, so a preview can differ from the source change in those
  cases.
- An application that keeps rewriting a hidden element's inline `display`
  replays the projection on each write.
- Moves and wraps still change the page's structure; a move the application
  overrides is still not applied again.
