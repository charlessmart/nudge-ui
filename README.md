# Nudge UI

A design panel for your codebase. 
Nudge is a development-only visual inspector that turns browser edits into
prompts for your coding agent. Inspect a running app, preview design changes,
add comments, sketch over the page, and copy a structured prompt for your coding agent.

<img width="1339" height="947" alt="A heading selected on a page, with its size, layout and text styles in the Nudge panel" src=".github/assets/nudge-screen.png" />

## Get started

Run from your application's root directory:

```sh
npm create nudge-ui@latest
```

## Framework support

Vite with React and static HTML get the most testing. Next.js, Astro and React
Router's framework mode work but have had less testing, and Expo is the newest.

| Framework | Subpath | Setup | Status |
| --- | --- | --- | --- |
| Vite + React | `nudge-ui/vite` | Detected | 🟢 Beta. Tested the most. |
| Static HTML | `nudge-ui/static` | Detected | 🟢 Beta. Tested the most. |
| React Router (framework mode) | `nudge-ui/vite` | Detected | 🟡 Alpha. Works, but has seen fewer edge cases. |
| Next.js | `nudge-ui/next` | Detected | 🟡 Alpha. Works, but has seen fewer edge cases. |
| Astro | `nudge-ui/astro` | Detected | 🟡 Alpha. Works, but has seen fewer edge cases. |
| Expo (web) | `nudge-ui/expo` | Manual | 🧪 Pre-alpha. Expect rough edges. |

## Usage

| Shortcut | Action |
| --- | --- |
| `V` | Select elements|
| `C` | Comment tool |
| `P` | Pencil tool |
| Hold `A` | Interact with the app normally. |
| `Shift`-click | Select multiple elements. |
| `⌘`/`Ctrl`-click | Select the deepest element under the pointer. |
| Hold `Alt` | Measure distances between elements. |
| `Esc` | Clear the selection. |
| `Delete` / `Backspace` | Delete the selected element. |
| Arrow keys | Move the selected element before or after its siblings. |
| `Shift` + `↑` / `↓` in a value field | Nudge the value by 8px. |
| `Shift` + drag a spacing handle | Snap spacing to 8px steps. |
| `⌘`/`Ctrl` + `\` | Show or hide the inspector. |
| Hold `\` | Peek at the original, unedited app. |

### Canvas
The canvas allows you to open multiple pages of you app to compare flows, responsiveness and state.

**Duplicate** creates a live frame, a view into your running app. You can also hold `Alt` (`⌥`) or `⌘` and drag a frame by its bar.

**Unlink** (the unlink button beside a frame's URL) captures an unlinked frame: an independent HTML design with its own edits, which makes larger front-end design changes easier. Unlinked frames are stored under `.nudge/artifacts/`.

The **Frames** section of the sidebar lists the live frames, and under them what is on disk: **Unlinked** is `.nudge/artifacts/`, and **Flows** is `nudge/flows/`. The eye beside each shows it on the canvas or hides it, and its file stays where it is. When a file is deleted, or is not on the branch you change to, its frames leave the canvas; if it comes back, so do they, in the same place.

The **Components** tab opens any component by itself, in all its variants and states. What you change there changes every place that uses it. In the app, an edit to a component that passes its props on is for that one use; **Push changes to** makes it an edit to the component, and **Edit main component** opens it.

You can ask an agent to refine an unlinked frame, then use **Copy prompt for live app** to implement that design in application source. 

## Install

The initializer detects Next.js, Astro, Vite with React, or static HTML,
installs `nudge-ui`, and configures the integration.

Start your app with its usual development command and open the local URL.
Nudge starts closed: the app keeps its URL, and a Nudge button appears in the
top-right corner. Click it to open the editor. For static HTML, use the
`nudge-ui serve` command printed by setup.

In a monorepo, run setup inside the app directory. If detection is ambiguous,
select `nextjs`, `astro`, `vite-react`, or `standalone` with `--framework`:

```sh
npm create nudge-ui@latest -- --framework astro
```

Published packages require Node.js 20 or later; your framework may require a
newer version. This repository requires Node.js 22.12 or later and pnpm 10.

### Manual install

For manual installation, install `nudge-ui` as a development dependency and
use the host subpath: `nudge-ui/vite`, `nudge-ui/next`, `nudge-ui/astro`,
`nudge-ui/expo` (Expo web), or `nudge-ui/static`. The initializer does not detect
Expo yet, so Expo projects install manually. 
See the [package README](packages/nudge-ui/README.md#manual-installation) for configuration examples and supported versions.

## Hand off to a coding agent

Edit in the browser, then press **Copy prompt** and paste the prompt into your
agent. The prompt names each changed source location, the tokens involved, and
any comments, so the agent can implement the design in application code. Nudge
reconciles edits it can verify against the running page and keeps anything it
cannot prove.

This release removes the optional MCP integration; copying prompts is the only
handoff.

## Development and automated tests

Nudge is installed in development by default, but the editor starts closed.
Standard production builds contain no inspector bootstrap, identity attributes,
or token data.

- **Open the editor:** Click the floating Nudge button, or add `?nudge-ui=on` to
  the URL. The button adds the parameter for you.
- **Keep one tab closed:** Add `?nudge-ui=off`. The setting persists as you
  navigate in that tab and cancels a tab that opened the editor.
- **One server run:** Start with `NUDGE_UI=0`, for example `NUDGE_UI=0 pnpm dev`.
- **Framework configuration:** Pass `enabled: false`, for example
  `withNudgeUi(config, { enabled: false })` or `nudgeUiAstro({ enabled: false })`.

Automated browsers with `navigator.webdriver` enabled also get the plain app.
To test the editor, add `?nudge-ui=on` to the first URL or start the development
server with `NUDGE_UI=1`.


## License

Nudge UI is available under the [MIT License](LICENSE).
