# ADR-0057: Flow states show as snapshots until you use them

Date: 2026-12-05
Status: Proposed
Supersedes: ADR-0047's "Opening a flow adds one live frame per state", its rule
that steps run in each frame after the renderer's handshake, and its
consequence that every state is a live application instance

## Context

ADR-0047 opens one live frame per state, all at once. Each frame boots the whole
application plus the inspector client and the manifest, and all frames share
the editor's main thread. In a large Vite app an 11-state flow fired about
11,000 requests in 9 seconds and, with a throttled CPU, took about 19 seconds to
settle. Open flows are restored with the session, so every editor load paid
this again.

Two timers made a slow Canvas look like broken recipes. A frame's 15 second
load timer started when the frame mounted, not when it began to load, so frames
queued behind others timed out. Steps started on the renderer handshake, before
lazy route chunks rendered, and their wall-clock deadlines kept running while
the tab was in the background, where browsers throttle timers. The messages
("No visible button named X after 20000 ms") read like slowness even when the
recipe named a control the page no longer has.

## Decision

### A state is a snapshot until you use it

A flow frame shows a static capture of its state: the page's HTML after the
recipe ran, with stylesheets written out from the CSSOM and no application
scripts, made by the HTML capture of ADR-0030 and ADR-0051. The host stores it
as `.nudge/flows-snapshots/<flowId>/<stateId>.html` beside a JSON record of the
recipe hash, the source revision and the capture time, and serves it at
`/__nudge_ui__/flows/snapshots/<flowId>/<stateId>` with the inspector's renderer
bootstrap, as it serves artifact previews.

The capture keeps the identity attributes (`data-cid`, `data-src`,
`data-cprops`) and drops the inspector's own stylesheets, so a snapshot frame
can be inspected and its page's pending edits are projected onto it like onto
any frame. A snapshot never contains pending edits, so a recapture is never
needed to show one.

### One hidden frame captures, one state at a time

A single hidden frame, outside the board, loads a state's route with its
scenario, waits for the application to render, replays the steps and captures
the result. It is a Canvas renderer, so the application stays out of the
editor, but no draft is projected into it. It never takes focus. Captures run
one at a time: the selected frame first, then frames on screen nearest first,
then the rest, with priorities read again before each capture. The tab that
owns the workspace (ADR-0054) captures; others only show.

A failed replay still stores what the page showed, marked as failed, and the
frame shows the failure over it. A capture that cannot load or store is not
retried until the recipe or the source changes, or the person asks.

### When a snapshot is out of date

A snapshot is out of date when its state's recipe hash differs from the file's
(route, expected route, scenario and steps; not the label), or when the host's
source revision differs from the one it was captured under. Hosts report a
coarse revision with the flows: Vite and Astro count watcher events, the static
server counts settled changes, and Next.js and Expo use their sidecar
generation. Nudge's own folders, `nudge/flows/`, dependencies and build output
do not count. Each revision carries the server process's id, so a restart also
counts as a change. A host that reports none leaves only the recipe to decide.

A stale snapshot stays on screen, marked "Out of date", and is recaptured once
source changes have been quiet for four seconds. A changed recipe or a missing
snapshot is captured at once.

### Edit live

"Edit live" on a frame swaps it to the live application, which replays its
steps as before. Only one flow frame is live; selecting another frame, or none,
or pressing "Done" returns it to its snapshot. Leaving does not capture the live
frame: what the person clicked there is not the state, and pending edits are
already projected onto the snapshot. The snapshot is recaptured only if it went
out of date meanwhile.

Selecting a frame or an element does not go live. Style edits work on the
snapshot, and swapping documents on selection would drop the selection the
person just made.

"Refresh" on a flow in the Flows tab captures all its open states again, and on
a frame captures that state again.

### Honest timing

- A frame's load timer counts visible time only, in two parts: 60 seconds for
  the document to load, then 15 seconds for the handshake.
- A replay waits for the document to complete and its DOM to be quiet for
  300 ms, at most 8 seconds, before step 1. Attribute-only changes such as
  animated styles do not count as activity.
- Step deadlines count only time the tab is visible.
- A step looks again when the DOM changes, and every 250 ms otherwise, instead
  of a full text scan every 25 ms. A text the page does not contain is ruled
  out with one read of the body's text, and names are matched before asking
  for layout.
- A step that finds nothing says so in terms of the recipe: "Couldn't find a
  button named "X" after 5 s. Closest on the page: "Y", "Z". The flow may be
  out of date." A hidden or disabled match is named as such.

### The status file is unchanged

Every replay, by the capture frame or a live frame, still writes its result to
`.nudge/flows-status.json` as ADR-0047 specifies.

## Consequences

- Opening the 11-state flow in the same app made about 3,200 requests in the
  first 10 seconds instead of about 11,000, with at most one application
  instance besides the editor. States appear one by one as they are captured.
  Reopening with current snapshots made about 350 requests, and every frame
  showed its snapshot at once.
- A snapshot frame still loads the inspector client and the manifest, so its
  renderer can select and preview. That is about a second of main-thread work
  per frame and one manifest request each.
- A snapshot shows layout from captured CSS, so it follows a frame resize, but
  JavaScript-driven layout, canvases redrawn on resize, video and animation do
  not run. Component semantics that need the application's runtime, such as
  callsites read from React fibers, need Edit live.
- A dev server restart makes every snapshot out of date, and they are recaptured
  in the background while the old ones stay on screen.
- States are captured only while an editor tab is open, as results were before.
- Snapshot files can be several megabytes and are not meant to be committed;
  they live in `.nudge/`, which is ignored.
- Image thumbnails at low zoom and capture without a browser tab remain open.

## Verification

- Unit suites cover snapshot storage and routes, the source revision, recipe
  hashing, staleness, capture order and one-at-a-time running, the live swap,
  the readiness wait, visible-time deadlines, failure messages, and identity
  attributes and managed styles in a capture.
- `examples/standalone-html/tests/flows.spec.ts` opens a flow, checks every
  state's snapshot, the status file, a recapture limited to an edited state,
  and a frame going live and back.
