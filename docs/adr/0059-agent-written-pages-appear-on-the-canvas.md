# ADR-0059: Agent-written pages appear on the Canvas, added with `nudge-ui add`

Date: 2026-12-16
Status: Proposed
Supersedes: ADR-0044's rule that presenting a page is a user action through
**Add page**, for HTML artifacts; ADR-0051's prompt that has agents name
artifact folders and write their metadata by hand
Amends: ADR-0030's rule that an artifact's `sourceUrl` is an absolute URL

## Context

A common loop is asking a coding agent for several HTML variants of one page and
comparing them side by side on the Canvas. Since ADR-0044 the agent writes each
variant to `.nudge/artifacts/<id>/` and the person then opens the navigator,
clicks **+** and picks it, once per variant.

Writing a folder by hand is also fragile. The folder name must be a slug and an
8-character hex suffix, `metadata.json` must repeat it exactly, `capturedAt` must
be milliseconds, `sourceUrl` must be a full URL on the page's origin, and the same
HTML goes to two files. Any slip is silently left out of the listing (ADR-0051),
and a guessed port in `sourceUrl` adds a frame that a reload then throws away,
because saved frames must be on the page's origin.

ADR-0044 removed MCP because an agent connection was unreliable, while writing
files worked with every agent. ADR-0047 then let agent-written flow files drive
the Canvas. The same applies here: nothing needs a connection, only a file and a
browser that reads it.

## Decision

### New artifacts are placed on their own

While the Canvas is shown, the tab that owns the workspace (ADR-0054) lists
`.nudge/artifacts` every two seconds, while visible and while drafts are not
locked. An artifact it has not seen before is placed on the Canvas with no
opt-in flag.

- **What counts as new.** The session stores the IDs the Canvas has seen,
  `knownArtifactIds`. Anything listed outside that set is new; after each listing
  the set becomes exactly what is listed, so deleted artifacts leave it. A
  session without the set, which includes a first visit and every session saved
  before this change, takes its first listing as seen, so opening the editor
  never fills the Canvas with old work. Artifacts written while no editor is
  open are placed the next time one opens.
- **What is never placed.** An artifact this tab is creating for a frame it
  places itself (unlinking, iterating), recorded before its folder is written,
  and an artifact a frame already shows. A frame the person removed stays off
  the Canvas because its ID is already seen, including one first placed through
  **Add page**, which marks it seen; **Add page** still lists it until its
  artifact is released.
- **Where it goes.** One listing's arrivals are placed oldest first in a row
  below the board, at their recorded viewport, as one undo step. Arrivals within
  two minutes of the last extend that row, so variants written one at a time
  still line up side by side. Selection does not change, so the active draft
  stays put. On the Canvas the camera fits the row; in Focus it does not move.
  A toast names what was added.
- **Removal.** Removing an auto-placed frame releases its artifact like any
  other unlinked frame (ADR-0030). Agent-written pages are therefore deleted
  from disk once their removal leaves the undo timeline.

The extension's page surface has no board, and the landing demo has no project,
so neither watches.

### `nudge-ui add`

The `nudge-ui` binary, which only served static HTML, gains a second command:

```sh
npx nudge-ui add [file.html] [--title <title>] [--size <w>x<h>] [--route </path>] [--root <dir>]
```

It writes one artifact folder: an ID from the title and a random suffix,
`document.html` and `preview.html` with the same HTML, and `metadata.json`. The
folder is renamed into place, so a listing never sees half of it. It needs no
running server; the editor finds the folder on its next listing. It prints the
ID and the path of `document.html`, which the agent edits from then on, as with
any unlinked frame.

- **Title**: `--title`, else the page's `<title>`, else the file name.
- **Size**: `--size`, else 1440×900.
- **Route**: `--route`, a path such as `/pricing`, else `/`. A full URL is
  reduced to its path and query.
- **Project root**: `--root`, else the nearest folder that holds `.nudge`, then
  the nearest with a `package.json`, searching up from the file, or from the
  current folder when HTML comes from standard input.
- **Readable metadata.** The written metadata passes the same check the listing
  uses: a title longer than it accepts is shortened, and a route it would refuse
  is an error, so a page the command reports as added always appears.
- **Drafts move.** A file already inside the project's `.nudge` folder, but not
  inside `.nudge/artifacts`, is moved; any other file is copied.

Assets are not inlined. An artifact is one self-contained HTML file, as before.

### `sourceUrl` is a route

An artifact's `sourceUrl` may be a path. The browser keeps only the path and
query of whatever is recorded and puts them on the page's own origin when it
adds a frame, both for **Add page** and for arrivals. A value with no HTTP route,
such as `localhost:3000/pricing`, becomes the origin's root, so a saved frame
always reads back. A port an agent guessed
no longer produces a frame that is dropped on reload. Hosts store the value as
given.

### The agent prompt

**Copy prompt** in **Add page** now asks for one self-contained HTML file per
design inside the project's `.nudge` folder, then `npx nudge-ui add` on it, then
further edits to the printed `document.html`. Keeping drafts in `.nudge` keeps
every design in one ignored place, and moving them leaves no second copy.

## Consequences

- An agent can put pages in front of the person with no manual step, and with
  one command instead of a hand-written folder.
- A Canvas can change while the person works in it. The camera moves to new
  frames on the Canvas, though selection does not; a burst of arrivals is one
  undo step per listing, not one in total.
- The seen set lives in the browser's session. Another browser, a cleared
  session, or a first visit treats what is on disk as seen, so those artifacts
  are reached through **Add page**.
- The listing is read every two seconds while the Canvas is shown, as flows are.
  It reads at most 200 metadata files.
- An agent that still writes folders by hand, following the old prompt, gets the
  same automatic placement once its folder is valid.

## Verification

- Unit suites cover argument parsing, root discovery, the written folder and its
  metadata, title fallbacks, moving drafts, arrivals (first listing, new,
  removed, created here, shown, deleted, locked drafts), row placement and its
  single undo step, route rebasing, and the seen set's save and restore,
  including sessions saved without it.
- `examples/sandbox/tests/add-page.dev.spec.ts` runs the built CLI against the
  dev server's project while an editor is open and checks that the frame, its
  content and the toast appear. It also checks that an artifact saved before a
  browser's first session waits in **Add page**.
