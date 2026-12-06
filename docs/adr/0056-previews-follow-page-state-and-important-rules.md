# ADR-0056: Previews follow page state and outrank important page rules

Date: 2026-12-05
Status: Proposed
Supersedes: ADR-0036 only where it says `!important` rules do not compete and
remain reported conflicts, and its consequence that the boost is computed only
when rules are projected

## Context

ADR-0036 raises each managed selector until it ties the strongest page rule
for the same properties on the elements it currently matches. The managed
sheet already re-raises itself when page stylesheets change. It does not when
page state changes: a class, `data-state` or `aria-*` attribute that the edited
element or one of its ancestors gains later, or an edited element that mounts
later, can make a stronger page rule match. The preview then disappears until
some unrelated edit re-projects the draft. Apps that toggle state classes on
interaction hit this on every click.

ADR-0036 also leaves page `!important` declarations as reported conflicts.
ADR-0053 already projects `!important` when the edited value is itself an
inline style, because specificity cannot win there either.

## Decision

- The managed sheet watches the elements its rules preview on, and their
  ancestors, for attribute changes, and re-raises itself at most once per
  frame after one. Inline `style` changes, identity attributes and
  inspector-owned attributes are ignored, because they do not change which
  page rules match. Elements the page inserts are checked against the managed
  rules once per frame; a newly matched element is watched and the sheet is
  raised again. Watching is per element and bounded, never the whole
  document's attributes.
- When an unlayered page rule that matches an edited element in the edit's
  state sets an overlapping property with `!important`, the managed
  declaration for that property is raised to `!important` as well, with the
  selector boost tying that rule. The page already overrides the property's
  interaction-state rules, animations and inline styles there, so the preview
  overrides nothing the page did not.
- The managed style element stays a direct child of the head, body or root.
  To follow a stylesheet that a component renders inside the app's markup, it
  goes after the top-level element holding that stylesheet, not next to it,
  because the app removes its own markup when it changes route. If the page
  removes the managed element anyway, it is put back the next frame.
- Layered `!important` rules still win, since they outrank unlayered ones,
  and stay reported conflicts.

## Consequences

- Previews keep showing as the page changes state, without re-projection.
- An `!important` competitor on one of several elements a rule targets raises
  the declaration for every element it targets.
- The prompt and durable intent are unchanged; priorities and boosts are
  document-local.
