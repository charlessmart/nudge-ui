# ADR-0061: Wrap and unwrap from the Layout title

Date: 2026-12-17
Status: Proposed
Supersedes: ADR-0058's "Add wrapper" button in the selection panel, its ⌘⌥G
shortcut, its rule that removing a wrapper is not offered, and its rule that a
wrapper outside a flex parent starts without a layout.

## Context

ADR-0058 put "Add wrapper" at the foot of the selection panel and only said why
a wrap was refused in an error toast after the user tried it. Wrapping is a
layout action, so the user looks for it in the Layout section, where design
tools put auto layout.

Regrouping a layout also needs the opposite: taking away an element the page
already renders while keeping what it holds. With three lines of text and a
`div` around the first two, moving the group to the last two means removing the
`div` and wrapping the other pair. Nudge could only revert its own wraps, from
the changes list.

## Decision

**One auto layout toggle on the Layout title.** An icon button at the end of
the Layout section's title row, drawn after the auto layout icon design tools
use, works as their auto layout toggle does. On a single selected element that
already lays out what it holds, a flex or grid container or a wrapper Nudge
added, it shows as active, and clicking it removes that element and keeps its
contents. Otherwise clicking it wraps the element in a new flex wrapper. A
block container is wrapped, not removed. Shift+A, the key design tools use
for auto layout, always wraps; it replaces ADR-0058's ⌘⌥G, and holding A
without Shift still lets the app take the pointer on the Canvas. The page target has
no toggle.

**Several selected elements get a full-width button.** With more than one
element selected, the Layout section starts with an "Add flex" button that
shows Shift+A, since users don't expect a browser inspector to add elements.
Once the wrapper exists it is selected, and the title's toggle takes over.

**Every wrapper starts as flex.** A flex parent's flow still carries into it.
Otherwise it starts as `flex`, or `inline-flex` around inline elements, in a row
when the elements sit side by side and a column when they stack, so its gap and
alignment can be edited straight away. Block children lose margin collapsing
inside it, which the preview shows.

**Size is its own section**, between the selection and Layout, so the Layout
section is about how an element arranges its children.

**A refused action is disabled up front.** The toggle runs its checks before
anything is committed. When they fail, the button is disabled and its tooltip
says why, as the toast used to. A check that only fails at commit, when
elements can't be told apart from identical ones, keeps its toast. A refused
Shift+A still explains itself in a toast.

**An unwrap is a structural change.** `StructuralUnwrap` records the element,
its parent, and each element it holds with where that element is written, as a
wrap records the elements it goes around. The preview moves every node the
element holds, text included, to just before it, and hides the emptied element
as a delete preview does (ADR-0060), so the page's renderer still finds every
node it rendered and structural readers treat the element as gone. Reverting
or undoing puts the nodes back and shows it again. When the page re-renders the
element or its contents, the unwrap is reported overridden and is not applied
again, as a move is.

**Only what source can express is unwrapped.** The element must be a layout
container (`div`, `span`, `section`, `article`, `aside`, `header`, `footer`,
`main`, `nav`, `hgroup`). It must be traced and have a traced parent, and the
parent must be able to hold its contents. It must not be a component's root,
which is written in the component's definition and would change every use, or
one item of a list rendered from one place.

**Removing a wrapper Nudge added reverts its wrap**, with its styles and the
changes that depend on it, as ADR-0058's revert does. Either kind of removal
selects the elements the wrapper held.

**The prompt asks to remove the element and keep its contents**, under the
element's heading: "Remove it but keep what's inside: the 3 elements it holds
take its place, directly inside the `<section>` (file:line:column)." An unwrap
verifies once the elements it held sit directly in its parent, in order. They
are found by component, file, tag and rendered evidence when their lines moved,
as wrapped elements are.

**A replay keeps each wrapper node.** Rebuilding the structural preview puts a
wrapper's existing element back instead of creating a new one, so a selected
wrapper stays selected when another structural change or a page re-render
rebuilds the preview.

## Consequences

- Unwrap and wrap compose: elements an unwrap moved into the parent are
  siblings there, so they can be wrapped in a different group.
- The removed element's own styles go with it, and its contents join the
  parent's layout. The preview shows this before anything is handed off.
- On pages without source, such as those the extension inspects, the prompt
  names the element and its parent by their rendered evidence and DOM path.
- A multi-selection of identical repeated items, which the panel can't edit,
  shows no Layout section and so no toggle; wrapping only some items of a
  list was already refused.
- Persisted drafts without unwraps keep their meaning.
