# Nudge UI

Edit the look of your running app in the browser, then hand the changes to your
coding agent. Nudge UI is a development-only visual inspector for Next.js,
Astro, Vite with React, and static HTML.

Select an element, adjust its design, and see the result immediately. Copy a
structured prompt to apply the changes to your source code. Nudge previews app
edits; your coding agent implements them.

![A heading selected on a page, with its size, layout and text styles in the Nudge panel](https://raw.githubusercontent.com/charlessmart/nudge-ui/main/.github/assets/nudge-screen.png)

## Get started

Run this from your application's root directory:

```sh
npm create nudge-ui@latest
```

The initializer installs `nudge-ui` and configures your framework. Start your
app with its usual development command and open the local URL. Nudge starts closed: click the floating Nudge button in the
top-right corner, or add `?nudge-ui=on`, to open the editor.

Requires Node.js 20 or later. Your framework or build tool may require a newer
version. Supported host versions are Vite 5+, React Router 7+ in framework mode,
Next.js 15.3–16.x, Astro 5+, and Expo web bundled with Metro (its CommonJS
`metro.config.js` needs Node.js 20.19+);
React integrations support React 18 and 19. Framework peer dependencies are
optional, so you only need the tools your app uses.

## What you can do

- **Inspect and edit:** Preview layout, spacing, typography, colors, backgrounds,
  borders, shadows, text, design tokens, and supported component props.
- **Compare pages:** Open routes in Canvas frames, resize them, and create linked
  duplicates to compare the same design at different viewport sizes.
- **Explore alternatives:** Unlink a frame into an independent HTML design,
  refine them, and ask an agent to implement your chosen design in the live app.
- **Explain changes:** Add comments alongside visual edits, or sketch over the page and copy the image to paste into your agent.
- **Hand off to an agent:** Copy a prompt with source context, comments, and
  the exact design changes.

## Use the editor

| Tool | Shortcut | Action |
| --- | --- | --- |
| Select | `V` | Select elements to inspect and edit. |
| Comment | `C` | Attach a note to an element. |
| Pencil | `P` | Draw, add shapes and text on the page, then take a screenshot. |
| Use app normally | Hold `A` in Canvas | Interact with the app. You can also select this tool in the toolbar. |

### Component props

Select a component to change its props. Nudge reads them from its TypeScript
types, and shows the default of a prop that is not passed. A `number` gets a
field. To get a slider too, say how far it goes in a comment on the prop:

```ts
interface SignalProps {
  /** @min 0 @max 300 @step 5 */
  velocity?: number;
}
```

`@step` is optional.

Hold `Space` to pan the canvas. Use undo and redo to revisit edits and frame
changes. Comments and pending edits are saved locally.

Pages load as their frame comes near the view, and pause while it is out of
view. When more than eight pages are open, the ones you have not looked at for a
minute are put away, and load again when you go back to them. A page you clicked
or typed in with **Use app normally** always stays open.

Use **Duplicate** for a linked live frame, or the unlink button beside a frame's
URL for an unlinked frame: an independent HTML design. Unlinked frames save HTML
and CSS under `.nudge/artifacts/` in your project. They capture the rendered
design without the app's scripts. Unlinked frame prompts ask the agent to edit
that HTML; **Copy prompt for live app** asks it to
implement the design in application source.

After handoff, comments clear when Nudge detects that the target's content or
appearance changed at the same viewport size, with previews removed. This
detects a change; it does not verify that the note was satisfied. Missing or
ambiguous targets keep their comments.

## Hand off to a coding agent

Press **Copy prompt** in the inspector and paste the prompt into your agent. For
an unlinked frame, the prompt menu offers **Copy unlinked frame prompt** to keep
refining the standalone HTML, or **Copy prompt for live app** to implement the
design in application source.

### HTML pages from an agent

Ask an agent for HTML designs, such as five variants of a page, and they appear
on the Canvas side by side while the editor is open. **Copy prompt** in the
sidebar's **Unlinked** folder gives the agent these instructions: write each
design as one self-contained HTML file in `.nudge/`, then add it:

```sh
npx nudge-ui add .nudge/pricing-bold-header.html --route /pricing --size 1440x900
```

The page moves to `.nudge/artifacts/<name>-<id>/document.html`, and its frame
reloads whenever that file changes. Run `npx nudge-ui add --help` for every
option. The **Unlinked** folder lists what is in `.nudge/artifacts/`, and the eye
beside each frame shows or hides it on the Canvas. Deleting a file, there or on
disk, takes its frame away.

## Manual installation

Install the package as a development dependency:

```sh
npm install --save-dev nudge-ui
```

Choose the integration for your host. There is no root `nudge-ui` import.

### Vite with React

Wrap your existing `vite.config.ts` configuration:

```ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { withNudgeUi } from "nudge-ui/vite";

export default withNudgeUi(defineConfig({
  plugins: [react()],
}));
```

For authored workspace packages outside the app root, pass their directories
with `sourceRoots`, for example `withNudgeUi(config, { sourceRoots: ["../../packages/ui"] })`.
Dependency and generated-output directories remain excluded. Vite and Astro
also accept `debug: true` for experimental DOM parent and child navigation.

### React Router (framework mode)

With or without server rendering, wrap the same `vite.config.ts`, here with React
Router's plugin instead of React's:

```ts
import { reactRouter } from "@react-router/dev/vite";
import { defineConfig } from "vite";
import { withNudgeUi } from "nudge-ui/vite";

export default withNudgeUi(defineConfig({
  plugins: [reactRouter()],
}));
```

During development, the dev server adds Nudge's scripts to the `<html>` from your `root.tsx`.
The file itself does not change.

In the component library, a component that uses `Link` or reads the route needs a router
around it. Choose **Copy setup prompt** on its page, and your agent adds one.

### Next.js

Wrap your `next.config.ts` configuration:

```ts
import { withNudgeUi } from "nudge-ui/next";

const nextConfig = {};

export default withNudgeUi(nextConfig);
```

The integration supports Webpack and Turbopack. Use `sourceRoots` for authored
workspace directories outside the application root.

### Astro

Add the integration to `astro.config.ts`:

```ts
import { defineConfig } from "astro/config";
import { nudgeUiAstro } from "nudge-ui/astro";

export default defineConfig({
  integrations: [nudgeUiAstro()],
});
```

`withNudgeUi(defineConfig(...))` from `nudge-ui/astro` is also supported and is
the form used by the initializer.

### Expo (web)

Wrap the Metro config in `metro.config.js`, then run `npx expo start --web`:

```js
const { getDefaultConfig } = require("expo/metro-config");
const { withNudgeUi } = require("nudge-ui/expo");

module.exports = withNudgeUi(getDefaultConfig(__dirname));
```

Nudge inspects the web build that react-native-web renders. iOS and Android
bundles and `expo export` builds are left untouched. The prompt asks the agent
for React Native styles rather than CSS. Use `sourceRoots` for authored workspace
directories outside the app root, and `primitiveModules` to list other libraries
whose components forward `dataSet` to a `View`.

### Static HTML

Serve a directory of HTML, CSS, and assets:

```sh
npx nudge-ui serve ./prototype
```

The server binds to loopback, instruments HTML in memory, and reloads after file
changes. Dot-prefixed files and directories, including `.env`, are not served.

## Development and automated tests

Nudge is installed in development by default, but the editor starts closed.
Standard production builds exclude the inspector bootstrap, identity attributes,
and token data.

- **Open the editor:** Click the floating Nudge button, or add `?nudge-ui=on` to
  the URL. The editor keeps the app's path, query, and hash.
- **Disable for one tab:** Add `?nudge-ui=off`. The setting persists as you
  navigate in that tab and cancels a tab that opened the editor.
- **Disable for one server run:** Start the server with `NUDGE_UI=0`, for example
  `NUDGE_UI=0 npm run dev`.
- **Disable in framework configuration:** Pass `enabled: false`, for example
  `withNudgeUi(config, { enabled: false })` or `nudgeUiAstro({ enabled: false })`.

Automated browsers with `navigator.webdriver` enabled also get the plain app by
default. To test the editor, add `?nudge-ui=on` to the first URL or start the
development server with `NUDGE_UI=1`.

## Package entry points

Use `nudge-ui/vite`, `nudge-ui/next`, `nudge-ui/astro`, `nudge-ui/expo`, or
`nudge-ui/static` for host integration. `nudge-ui/testing` provides consumer test fixtures, and
`nudge-ui/virtual-design-tokens` provides ambient types for the token transport
module. Imports under `nudge-ui/internal/*` are implementation details and may
change without notice.

## Links

[Initializer](https://www.npmjs.com/package/create-nudge-ui) ·
[Repository](https://github.com/charlessmart/nudge-ui) ·
[Issues](https://github.com/charlessmart/nudge-ui/issues) ·
[MIT license](https://github.com/charlessmart/nudge-ui/blob/main/LICENSE)
