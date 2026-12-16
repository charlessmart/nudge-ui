# ADR-0058: Wraps add a wrapper the agent writes

Date: 2026-12-07
Status: Proposed

## Context

Rearranging a layout often needs an element that does not exist yet: a
wrapper around a few siblings that owns their padding, gap or background.
Nudge could move and delete rendered elements (ADR-0031, ADR-0038) but could
not add one, so the user had to describe the wrapper in a comment and could
not preview its spacing.

A new element has no source site. Every edit path addresses elements by the
`data-cid` and `data-src` tags the compiler writes, so an element the preview
adds would be invisible to selection, style edits, moves and Canvas frames.

The wrapper's markup is also not Nudge's to choose. Projects wrap content in
their own layout components (`Stack`, `Box`, a styled `section`), and the
agent knows which one fits better than a prompt that says `div`.

## Decision

**A wrap is a structural change.** `StructuralWrap` records the adjacent
sibling elements it goes around, their parent as a rendered-instance
reference, and, as in ADR-0038, the invocation whose children the parent
renders. Each wrapped element also records where it is written: its own tag,
or the callsite of the outermost component whose root it is, so the prompt
names the JSX in the parent's file rather than a component's definition.

**The wrapper's identity comes from the wrap.** Projection inserts a `div`
tagged `data-cid="nudge-ui-wrapper"` and `data-src="nudge-ui:wrapper:<id>"`.
Every document derives the same tags from the change id, so the wrapper can
be selected, styled with ordinary style records, used as a move destination
and projected into Canvas frames without a new path. A wrapper reference
resolves by those tags alone, because its copy changes as elements move in
and out of it.

**A wrap starts with the parent's layout.** In a flex parent the wrapper
continues the parent's direction, wrap, alignment and gap, and grows when a
wrapped element grew; inline elements in a block parent get an
`inline-block` wrapper. These are style records committed with the wrap as
one undoable edit, so they show in the panel and the prompt like any other
style. A grid parent gets no starting style.

**Only what source can express is wrapped.** The elements must be traced
siblings with nothing but whitespace between them, under a traced parent
that may hold a `div`. Part of a list rendered from one place is refused,
since those items have no JSX of their own.

**The prompt asks for a wrapper, not a `div`.** It names the first and last
wrapped JSX, the parent, and the wrapper's styles as values to end up with:

```
A new wrapper:
- Wrap the <PlanCard> at line 42 through the <p> at line 48 in a new wrapper, inside the <section> (src/pages/Pricing.tsx:40:5).
- Style the new wrapper: display: flex; flex-direction: column; gap: 24px; padding: 32px.
```

Moves, comments and interaction-state styles that address the wrapper are
written under the same heading. Several wraps are numbered.

**A wrap is undone with what depends on it.** Reverting a wrap also removes
its wrapper's styles, changes that address the wrapper, and wraps nested in
it. Deleting a wrapper is not offered; undo or revert the wrap instead.

**A wrap verifies with its styles.** After handoff, a wrap is reconciled once
its elements share one new element inside their old parent and that element
paints every requested style. Writing the wrapper shifts the lines below it,
so wrapped elements are found by their component, file, tag and rendered
evidence when their recorded site no longer matches. The wrapper's styles
never verify on their own.

## Consequences

- The wrap is available from the selection panel's "Add wrapper" button and
  ⌘⌥G (Ctrl+Alt+G), on the page and in Canvas frames, which forward the
  chord to the controller that owns the selection.
- The preview moves React-owned nodes into an element React does not know,
  as moves already do. A re-render that changes a wrapped element in place is
  unaffected, and one that replaces it is reported as an override. One that
  inserts or removes a node next to a wrapped element can make React throw,
  because the parent React expects no longer holds it; moves share this risk.
- A wrap that is still pending, a newer unsent wrapper style, an
  interaction-state style or another change addressing the wrapper keeps the
  wrap unverified. Nested wraps therefore stay pending until handed off one
  at a time.
- An HTML iteration saved with a wrapper keeps its tags. Styles added to it
  afterwards are prompted as styles on an ordinary element.
- Wrapping in a grid gives the wrapper one cell and changes the layout; the
  preview shows this before anything is handed off.
- Persisted drafts without wraps keep their meaning.
