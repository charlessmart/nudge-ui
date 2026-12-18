# Workaround comments left for review

These comments were left in the code during the comment cleanup because they describe a workaround, hack, temporary measure, or limitation that a code improvement could remove. Each entry shows the file, the comment, and a suggested better fix.

## Inspector canvas

### packages/nudge-ui/src/inspector/canvas/frameContent.ts
#### Line 23
> /** Mirrors NUDGE_UI_COMPONENTS_PATH from the transport routes. */
Suggested better fix: Export the components path from the transport routes module and import it here, rather than duplicating the literal in `COMPONENTS_PATH`.

### packages/nudge-ui/src/inspector/canvas/pageTimers.ts
#### Line 12
> /** Whether the timer was asked for by the inspector itself: the frame past this function, `scaled` and the timer wrapper. */
Suggested better fix: `requestedByInspector` depends on a fragile stack-frame index; mark inspector-owned timers explicitly or avoid stack inspection through a dedicated wrapper/helper.

### packages/nudge-ui/src/inspector/canvas/rendererBootstrap.ts
#### Line 357
> // The controller's listener may attach after the renderer boots; retry briefly, and every path is idempotent.
Suggested better fix: Replace the timed `renderer-hello` retry loop in `solicitHandshake` with an explicit handshake acknowledgement or queued listener-ready signal so startup order cannot drop the message.

### packages/nudge-ui/src/inspector/canvas/rendererBootstrap.ts
#### Lines 543-544
> // A replayed pointerdown (a flow step) has no active pointer to capture, so the browser
> // throws. Panning still starts; only the capture is skipped.
Suggested better fix: In `installRendererPanProxy`'s pointerdown handler, skip `setPointerCapture` explicitly for replayed synthetic events instead of relying on a `try`/`catch` around the browser exception.

### packages/nudge-ui/src/inspector/canvas/CanvasWorkspace.tsx
#### Line 560
> // Wheel events can outrun the re-render that hands the gesture to the Canvas handlers.
Suggested better fix: Make the wheel handler read the current presentation/gesture state from the store consistently instead of compensating for stale React event wiring in `wheelZoomFromFocus`.

## Inspector style editors and tokens

### packages/nudge-ui/src/inspector/styleEditors/FlexControls.tsx
#### Line 161
> // A typed gap takes the items back out of a spread; the gap value itself is written by the field, which still saves it when justify-content is authored inline and cannot be changed here.
Nearby code: `FlexMainGapField` / `interceptRaw`.
Suggested better fix: Move the spread-restoring responsibility into the gap field's commit path instead of restoring `justify-content` from an input interceptor that cannot change an inline-authored value.

### packages/nudge-ui/src/inspector/styleEditors/SizeSection.tsx
#### Line 112
> // The browser may not report a ratio just written until it recalculates, so a click keeps its own state until the CSS it read changes.
Nearby code: `SizeSection` / `lockState`.
Suggested better fix: Derive the lock state from the requested edit plus the observed CSS revision instead of keeping a separate local state that compensates for the browser's delayed ratio report.

### packages/nudge-ui/src/inspector/styleEditors/SizeSection.tsx
#### Line 128
> // The inspector may not have re-read a value just written, so edits made here are remembered for removal.
Nearby code: `SizeSection` / `edited` ref.
Suggested better fix: Track sizes changed by this control per element through the edit store, or return the refreshed projection from the write, so removal does not need a local "already edited" set.

### packages/nudge-ui/src/inspector/styleEditors/SpacingField.tsx
#### Line 327
> // Some browsers report the used pixel size for horizontal auto margins; keep the authored keyword.
Nearby code: `PairedTokenField` / `committedValue`.
Suggested better fix: Resolve the paired value through a dedicated authored-value helper that preserves `auto` without a browser-specific special case in the commit path.

### packages/nudge-ui/src/inspector/tokens/dragPointerLock.ts
#### Line 63
> // Older implementations return void; a rejection still leaves pointer-capture dragging.
Nearby code: `startDragPointerLock` / `requestPointerLock`.
Suggested better fix: Hide the older-API return-type difference in a small feature-detected pointer-lock helper instead of branching on the possibly-void return value.

### packages/nudge-ui/src/inspector/tokens/resolution.ts
#### Line 63
> // A refresh resolves the same ancestor declarations in several passes; a microtask bounds how long an answer is trusted.
Nearby code: `probeResults` / `rememberProbeResults`.
Suggested better fix: Key the probe cache by a refresh generation token (or pass an explicit request-scoped cache) rather than expiring it after a microtask.

### packages/nudge-ui/src/inspector/tokens/resolution/cssomCollector.ts
#### Line 268
> // Not every TypeScript Window declaration types MutationObserver; the local cast keeps the observer document-local.
Nearby code: `documentRevisions` / `viewWithObserver`.
Suggested better fix: Declare a small local window-with-observer interface or helper type so the cast and its explanation disappear.

### packages/nudge-ui/src/inspector/tokens/resolution/cssomCollector.ts
#### Line 463
> // Chromium's CSSNestedDeclarations is not yet in lib.dom; identify its declaration-only shape conservatively.
Nearby code: `isNestedDeclarations`.
Suggested better fix: Add a local `CSSNestedDeclarations` interface and type guard, or feature-detect the constructor, instead of matching a conservative declaration-only shape.

### packages/nudge-ui/src/inspector/tokens/resolution/cssomCollector.ts
#### Line 641
> // jsdom does not currently expose CSSStyleSheet.ownerNode; the document stylesheet list and stylesheet element list retain the same order.
Nearby code: `collectRules` / `ownerNode` fallback.
Suggested better fix: Use a shared stylesheet-owner lookup helper that feature-detects `ownerNode` and keeps the fallback out of the main collection loop.

### packages/nudge-ui/src/inspector/tokens/resolution/ruleMatching.ts
#### Line 68
> // CSSOM cannot test a hypothetical pseudo-class, so strip it for a stable element match; the real rule is untouched.
Nearby code: `branchForState`.
Suggested better fix: Move the selector transformation into a named helper that documents its input/output contract, so the CSSOM workaround is isolated rather than embedded in the branch-matching loop.

### packages/nudge-ui/src/inspector/tokens/resolution/crossOriginStylesheets.test.ts
#### Line 38
> /** jsdom constructs stylesheets but cannot replace their text; parse through a transient `<style>` instead. */
Nearby code: `installReplaceSync`.
Suggested better fix: Extract the jsdom `replaceSync` shim into a shared test helper (or use jsdom's `cssom` parsing directly) so the fallback lives in one place.

## Inspector UI, projection, shell, overlay, and prompt

### packages/nudge-ui/src/inspector/overlay/dragPreview.ts
#### Line 4
> /**
>  * Lifts a dragged element out of the page while it moves. A copy follows the pointer; while the drop would land
>  * somewhere new, the element leaves the layout and an invisible copy fills that slot, so the page reflows around it
>  * before release. Without such a drop the element keeps its own box, invisible, so nothing shifts until the pointer
>  * finds a new place. Nothing here is a change: the move is still recorded by `moveElement` once the preview is gone.
>  *
>  * Limits of the copies, which are clones of the element's DOM:
>  * - `::before`/`::after` content is not frozen into the pointer copy, so decoration that depends on the element's
>  *   ancestors can drop out of it; `<canvas>` copies are blank and media copies show their poster or first frame.
>  * - The slot copy is inserted into the page's own (framework-owned) DOM for the length of the drag, where an app's
>  *   `MutationObserver` can see it. It carries no identity attributes and is removed before the move is recorded.
>  */
Suggested better fix (`DragPreview`): render the pointer copy with visible pseudo-elements and live/placeholder media instead of a plain clone, and keep the slot copy outside framework-owned DOM (for example in an overlay layer or shadow root) so the app observer never sees it.

### packages/nudge-ui/src/inspector/overlay/dragPreview.ts
#### Line 31
> /** Freezing styles reads every property of every node; past this many nodes the rest keep only their class rules. */
Suggested better fix (`FROZEN_NODE_LIMIT`): replace the node-count cutoff with a cheaper targeted style freeze (for example copy matched stylesheet rules or only inherited/box properties) so large subtrees do not silently lose computed styles.

### packages/nudge-ui/src/inspector/overlay/interactionStyles.ts
#### Line 9
> /**
>  * Host adapters tag every rendered element at build time, so the rules follow `data-cid`. The page surface tags elements lazily as the pointer reaches them, and a selector keyed on that attribute makes each new tag restyle the tagged element's whole subtree, which on a large page means a document-wide recalculation per hover.
>  */
Suggested better fix (`interactionCss`): avoid keying the page-surface rules on the lazily written `data-cid` attribute, for example target a stable inspector-owned marker or scoped element class so tagging one element never invalidates the whole subtree.

### packages/nudge-ui/src/inspector/overlay/interactionStyles.ts
#### Line 16
> // The spacing property is non-inheriting where the renderer could register it, so a handle hover restyles two elements rather than their subtrees.
Suggested better fix (`interactionCss`): apply the spacing cursor directly to the handle's two target elements, or guarantee the non-inheriting property registration, instead of conditionally falling back to inherited `cursor`.

### packages/nudge-ui/src/inspector/overlay/spacingGestures.ts
#### Line 79
> // Computed style is px; an authored rem/% is intentionally rewritten as px on commit.
Suggested better fix (`numberValue` / spacing edit commit): carry the authored unit metadata through the change record and commit the value in its original unit instead of reading computed px and rewriting it.

### packages/nudge-ui/src/inspector/overlay/spacingGestures.ts
#### Line 492
> // jsdom and some CSSOM implementations expose only the `gap` shorthand.
Suggested better fix (`gapValue`): read the `gap` shorthand and longhands through one shared CSSOM helper (or normalize gap expansion in test setup) so callers do not each carry a jsdom-only fallback.

### packages/nudge-ui/src/inspector/overlay/structuralGestures.ts
#### Line 26
> /** Temporary, document-local insertion point; canonical moves capture durable rendered-instance refs instead. */
Suggested better fix (`DropLocation`): separate the ephemeral DOM insertion point from canonical move data, or have canonical moves consume rendered-instance refs directly so `DropLocation` does not need a temporary marker.

### packages/nudge-ui/src/inspector/overlay/wrapSelection.ts
#### Line 10
> /** A Canvas frame applies the wrap when the controller's projection message arrives, a moment after the commit. */
Suggested better fix (`whenWrapperRendered`): have the wrap commit return or await a frame acknowledgement instead of racing projection delivery with a `MutationObserver` and 2-second timeout.

### packages/nudge-ui/src/inspector/projection/managedStylesheet.ts
#### Line 105
> /**
>  * Page CSS that arrives after an edit, such as a lazily loaded chunk, can land after the managed sheet or outrank the
>  * boost the edit was written with. So can page state: a class, `data-state` or `aria-*` attribute that an edited
>  * element or one of its ancestors gains later, or an edited element that mounts later, can make a stronger rule match.
>  * Once per frame after any of these, the managed sheet moves back to the end and is raised again. Only the edited
>  * elements and their ancestors are watched for attributes; rules a library adds with `insertRule`, as Emotion and
>  * styled-components do in production, make no mutation and fire no load, so they are only seen at the next projection.
>  */
Suggested better fix (`guardPage`): observe stylesheet rule insertions (for example hook `CSSStyleSheet.insertRule`/adopted sheets or poll stylesheet revisions) so `insertRule` updates are detected without waiting for the next projection.

### packages/nudge-ui/src/inspector/prompt/clipboardHandoff.ts
#### Line 154
> /** A check briefly removes the copied preview, so reconciling nothing doubles the interval to avoid flashing on continuously mutating pages. */
Suggested better fix (`startClipboardHandoffController`): verify the handoff without removing and restoring the preview each check (for example verify against the DOM without mutating it), removing the need for interval backoff as a flashing workaround.

### packages/nudge-ui/src/inspector/shell/scrollIsolation.ts
#### Line 15
> /**
>  * The inspected page may lock its own scrolling with a wheel listener. Keep inspector wheel gestures from
>  * reaching the page, and move the nearest inspector scroller by hand when the page has already cancelled
>  * the event before the inspector sees it.
>  */
Suggested better fix (`isolateInspectorWheel`): register the wheel listener in the capture phase above page scroll locks (or stop page listeners from seeing inspector wheel events earlier) so the scroller can scroll natively without manual `scrollTop`/`scrollLeft` compensation.

### packages/nudge-ui/src/inspector/shell/InspectorShell.css
#### Line 209
> /* The icon button's own hover is the control's resting colour, which would show no change. */
Suggested better fix (`.copy-prompt__clear-changes.icon-button:hover`): give the clear button an explicit hover variant/token instead of overriding an icon-button hover colour that collides with the control's resting colour.

### packages/nudge-ui/src/inspector/shell/InspectorShell.css
#### Line 397
> /* Doubled class: .editor__title-row, declared later, would otherwise win with space-between. */
Suggested better fix (`.editor__title-row.editor__title-row`): lower or scope the later `.editor__title-row` rule so the specificity war does not require a doubled class selector.

### packages/nudge-ui/src/inspector/shell/InspectorShell.css
#### Line 526
> /* A pressed icon button scales, and a transformed button becomes the containing block of its stretched hit area, shrinking it mid-click. */
Suggested better fix (`.editor__title-row--add .icon-button.editor__add-trigger:active`): avoid stretching the hit area from a transformed button, or put the overlay on a non-transformed wrapper, so the pressed transform does not need to be disabled.

### packages/nudge-ui/src/inspector/ui/AtRuleContext.css
#### Line 17
> /* The dot sits half outside its field, and a nudge drag clips or restyles that edge, so it steps aside for the whole drag and spring-back. Hiding is instant; it fades back in once the field settles. */
Suggested better fix (`.at-rule-context__dot` drag state): avoid clipping or restyling the field edge during drags (for example keep overflow visible or move the dot in a drag-safe layer) so the dot does not need to hide and re-show during the gesture.

### packages/nudge-ui/src/inspector/ui/AtRuleContext.css
#### Line 39
> /* Doubled class: .tooltip__popup is declared later and would otherwise win the padding. */
Suggested better fix (tooltip popup padding override): lower the later `.tooltip__popup` rule or order declarations so the override does not depend on a doubled class selector.

### packages/nudge-ui/src/inspector/ui/customCursors.ts
#### Line 9
> /**
>  * Registers the spacing cursor property as non-inheriting, so writing it restyles only the element it is set on. The `cursor` property inherits, and a write on a large container (or the root) restyles every descendant on each handle hover. False when the browser cannot register properties, and callers fall back to writing `cursor`.
>  */
Suggested better fix (`registerSpacingCursorProperty`): stop relying on inherited `cursor` writes as the fallback (set the spacing cursor directly on the target elements), or feature-gate the cursor approach so callers do not branch on property registration.

### packages/nudge-ui/src/inspector/ui/InlineStyleWarning.css
#### Line 35
> /* Blocked controls are disabled, so the wrapper receives hover for the tooltip. */
Suggested better fix (inline-style warning wrapper hover): keep the blocked control focusable/hoverable with `aria-disabled` (or attach the tooltip trigger to a non-disabled wrapper element) instead of relying on a disabled control's wrapper to receive hover.

### packages/nudge-ui/src/inspector/ui/shake.ts
#### Line 3
> // Reading a layout property flushes the removal so re-adding the class restarts the animation.
Suggested better fix (`shake`): use the Web Animations API or an animation-name reset with `requestAnimationFrame` instead of forcing a synchronous layout flush to restart the CSS animation.

## Inspector component semantics, sketch, runtime, and related modules

### packages/nudge-ui/src/inspector/componentSemantics/textBinding.ts
#### Line 160
> `/* NodeFilter.SHOW_TEXT */`
Symbol: `textNodesFor`
Suggested better fix: Use the named constant `NodeFilter.SHOW_TEXT` (from the document's realm) instead of the magic number `0x4`, which needs an inline comment to identify it.

### packages/nudge-ui/src/inspector/componentSemantics/textBinding.ts
#### Line 236
> // Compatibility fallback for adapters predating multiplicity: it can prove one root, never an arbitrary count.
Symbol: `mountedCountFor`
Suggested better fix: Make multiplicity part of the adapter contract and remove the legacy single-root probing fallback; older adapters can return an explicit count or fail closed.

### packages/nudge-ui/src/inspector/sketch/useSketchGestures.ts
#### Line 33
> /** Screen-pixel eraser reach; must match the cursor ring. */
Symbol: `ERASER_RADIUS_PX`
Suggested better fix: Export one shared eraser-radius constant used by both the hit radius and the cursor SVG so the two cannot drift apart.

### packages/nudge-ui/src/inspector/sketch/useSketchGestures.ts
#### Line 135
> // Choosing the first stroke's frame must preserve the stroke already in progress.
Symbol: `useSketchGestures` (`open` effect)
Suggested better fix: Reset session state explicitly when the sketch opens or closes instead of relying on the effect dependency array omission; split the lifecycle reset from target changes.

### packages/nudge-ui/src/inspector/inline-text/inlineTextLifecycle.ts
#### Line 1
> // Keeps canonical-history clearing independent of the editor without importing it back through a circular edge.
Symbol: module top / `registerInlineTextClearHandler`
Suggested better fix: Move the clear-handler registry into a module both sides can import without a cycle, or invert ownership so the editor clears diagnostics directly; then the circular-import workaround can be removed.

### packages/nudge-ui/src/inspector/flows/FlowFrames.tsx
#### Line 45
> {/* Stays mounted while the menu is open: swapping the tooltip's wrapper away would remount the trigger the popover anchors to. */}
Symbol: `AddFlowMenu`
Suggested better fix: Have `Tooltip` forward the trigger element without an extra wrapper and anchor the popover directly to a trigger ref, so conditional wrapper mounting cannot break the anchor.

### packages/nudge-ui/src/inspector/selection/selectionTarget.ts
#### Line 72
> // The stack already holds the SVG root as a selection element; reuse that value rather than asserting its type.
Symbol: `resolveSelectionTarget`
Suggested better fix: Widen `trackedElementStack` to return `Element[]` with a typed selection element result (or store the source element separately) so the SVG root can be returned directly without the assertion-avoidance variable and cast.

## Inspector remaining modules

### packages/nudge-ui/vitest.config.ts
#### Line 7
> // Next.js suites spawn real sidecars and debounced watchers; parallel files contend and miss their window.
Suggested better fix: Isolate each Next.js suite's sidecar port and watcher readiness instead of disabling file parallelism globally.

### packages/nudge-ui/vitest.setup.ts
#### Line 1
> // jsdom has no top layer, so nothing is modal; stubbing :modal skips Floating UI's slow per-update check.
Suggested better fix: Configure Floating UI's modal check for the test environment or polyfill `:modal` only for the affected components, instead of monkey-patching `Element.prototype.matches` globally.

### packages/nudge-ui/vitest.setup.ts
#### Line 9
> // Unit tests have no frame to preview a draft in, so the active draft is applied to the test document directly.
Suggested better fix: Extract a reusable test frame harness so tests preview drafts through the real frame path instead of installing a loopback renderer in global setup.

### packages/nudge-ui/src/inspector/client.test.ts
#### Line 53
> // Node's real BroadcastChannel would carry messages between tests and cannot build jsdom's MessageEvent on Node 22.
Suggested better fix: Install an isolated BroadcastChannel fake (or a jsdom-compatible MessageEvent) once in test setup instead of stubbing the global per test.

### packages/nudge-ui/src/inspector/client.test.ts
#### Line 91
> // Calls its listeners directly: Node 22's EventTarget rejects jsdom's MessageEvent.
Suggested better fix: Use a shared test channel helper or a jsdom-compatible MessageEvent so `FakeChannel` can dispatch through standard `EventTarget`.

### packages/nudge-ui/src/inspector/comments/verification.ts
#### Line 38
> // Deliver projection mutation records before accepting another source signal.
Suggested better fix: Have projectDraftToDocument resolve only after mutation records are delivered, instead of waiting one macrotask with `setTimeout(0)`.

### packages/nudge-ui/src/inspector/library/componentLibrary.ts
#### Line 70
> // A package manifest has no types to inspect, so its wrappers are known by name only.
Suggested better fix: Carry wrapper roles in package manifest metadata or read declaration-based roles instead of guessing from a `Provider|Context|Portal|Boundary` name regex.

### packages/nudge-ui/src/inspector/navigator/AddPageMenu.tsx
#### Line 74
> {/* Stays mounted while the menu is open: swapping the tooltip's wrapper away would remount the trigger the popover anchors to. */}
Suggested better fix: Compose the tooltip and popover around one shared trigger element or forwarded ref instead of relying on the `stableTrigger` workaround.

### packages/nudge-ui/src/inspector/__stubs__/loopbackRenderer.ts
#### Line 60
> // Plans are cached by draft revision, which restarts when a test resets its drafts.
Suggested better fix: Reset the projection cache from the draft store's reset hook so callers do not need a separate `resetProjectionRevision()` workaround.

## Hosts, compiler, project, and transport

### packages/nudge-ui/src/compiler/componentContracts.ts
#### Line 466
> // Providers often render a hidden helper beside the context (an `<audio>` element, an effect watcher).
Suggested better fix (`rendersOnlyPlumbing`): Detect provider wrappers from their props or return contract (or the type checker) instead of short-circuiting on the `Provider` name suffix, so hidden helper elements do not need this special case.

### packages/nudge-ui/src/compiler/componentContracts.ts
#### Line 492
> // Without JSX, `createElement` may build anything.
Suggested better fix (`rendersOnlyPlumbing`): Inspect `createElement` call arguments or let the type checker resolve the returned element type, instead of conservatively treating every JSX-free component as UI.

### packages/nudge-ui/src/compiler/componentInstrumentation.ts
#### Line 119
> // Direct-compiler fallback: matches the authored import alone, unlike host resolution which traces re-exports.
Suggested better fix (`canWrapComponent`): Route the direct-compiler path through the same re-export tracing as host resolution, or share one resolution helper so the two paths cannot disagree on wrapped imports.

### packages/nudge-ui/src/compiler/packageComponentContracts.ts
#### Line 298-299
> // With children, a variant axis and no styling surface, a name is the only evidence left: a ThemeProvider takes
> // `attribute: "class" | "data-theme"`, a Heading takes `level: 1 | 2 | 3`.
Suggested better fix (`AMBIGUOUS_WRAPPER_NAME`): Derive wrapper status from declared props or return type (the checker is already available) instead of falling back to a name regex when structural evidence is ambiguous.

### packages/nudge-ui/src/compiler/projectComponentContracts.ts
#### Line 291
> // one unresolvable component must not hide the rest of the file
Suggested better fix (empty `catch` in component extraction loop): Report a diagnostic for the unresolvable component and narrow the guarded operation so the error does not need to be swallowed silently.

### packages/nudge-ui/src/compiler/reactIdentity.ts
#### Line 389
> // Not safe to wrap; the injected `data-src` still reaches the component's props, which is all the runtime needs to name it.
Suggested better fix (opening-element instrumentation branch): Make callsite wrapping safe for this element shape, for example by wrapping at a supported boundary or passing identity through props it already accepts, so the registration fallback is unnecessary.

### packages/nudge-ui/src/hosts/astro/integration.ts
#### Line 47
> // Plain Vite plugin records; the monorepo typechecks them against a different Vite major than Astro resolves, but the runtime contract is identical.
Suggested better fix (`nudgeUiAstro` `updateConfig` plugins): Align the Vite type version used by the monorepo with Astro's, or type the plugin list through a shared structural plugin interface so no cast is needed.

### packages/nudge-ui/src/hosts/astro/integration.ts
#### Line 51
> // SAFETY: Astro and this package resolve different Vite type versions, but both consume the same runtime Plugin contract.
Suggested better fix (`updateConfig` plugins): Depend on one Vite type version or introduce a narrow shared `Plugin` type for the runtime contract so the safety cast and comment can be removed.

### packages/nudge-ui/src/hosts/astro/projectContext.ts
#### Line 6
> /** The middleware entrypoint has no integration hook argument, so the Vite-resolved root is published as a module value. */
Suggested better fix (`createProjectContextPlugin`): Pass the resolved project root through Astro's config or middleware context instead of publishing a virtual module solely to bridge the missing integration hook argument.

### packages/nudge-ui/src/hosts/componentFramework/reactNative.ts
#### Line 14
> // Metro has no sheet entry yet; the library lists components but opens no sheets.
Suggested better fix (`createReactNativeComponentFramework` `runtimeModules`): Add a Metro sheet runtime module, or encode "sheets unsupported" as an explicit adapter capability rather than a `sheet: null` interim value.

### packages/nudge-ui/src/hosts/componentFramework/typeAwareContracts.ts
#### Line 52
> // From source the worker is a .ts module; Node 22 runs one only with type stripping switched on, as Node 23.6+ does by default.
Suggested better fix (`createWorkerRunner`): Emit or resolve a JavaScript worker module instead of adding `--experimental-strip-types` to `execArgv` for source runs on Node 22.

### packages/nudge-ui/src/hosts/expo/bootstrap.ts
#### Line 24-28
> /**
>  * Expo serves the web document from its own middleware, ahead of anything a Metro config can add, so the bootstrap
>  * travels in the bundle instead: a polyfill, which Metro runs before any module and therefore before React DOM loads.
>  * It does what the other hosts' `<head>` scripts do, and adds the client the way their `<body>` tags do.
>  */
Suggested better fix (`createExpoBootstrapScript`): Inject the bootstrap through Expo's web HTML middleware or an integration hook, so it does not need to travel as a Metro polyfill with native no-op guards.

### packages/nudge-ui/src/hosts/expo/config.ts
#### Line 92
> // Transform workers inherit the environment; Metro passes them no custom transformer options.
Suggested better fix (`withNudgeUi` settings handoff): Pass settings through Metro/Babel transformer options where available, or centralize the environment handoff in one documented helper instead of mutating `process.env`.

### packages/nudge-ui/src/hosts/expo/config.ts
#### Line 120-122
> // Expo SDK 54+ answers web polyfill requests itself and ignores the config's `getPolyfills`, so the
> // bootstrap is also registered to run before the main module. The bootstrap returns early without
> // `window` and `document`, so native bundles carry it but never execute it.
Suggested better fix (`getModulesRunBeforeMainModule` in `withNudgeUi`): Keep one bootstrap registration path that works across supported Expo SDKs, for example by feature-detecting the SDK instead of registering twice and relying on native early returns.

### packages/nudge-ui/src/hosts/expo/config.ts
#### Line 134
> // The component runtime imports React; resolved from Nudge UI's own folder it could load a second copy.
Suggested better fix (`resolveRequest` in `withNudgeUi`): Resolve React from the application project for Nudge's runtime modules or externalize it through Metro's resolver, instead of rewriting `originModulePath` in `resolveRequest`.

### packages/nudge-ui/src/hosts/expo/transform.ts
#### Line 78-83
> /**
>  * Metro gets no input source map from a Babel transformer, so the prelude must not add a line: it moves onto the first
>  * line, after any directive prologue (`"use dom"`, `"use client"`), keeping every later line where the author wrote it.
>  * The bootstrap import leads it, so every instrumented module pulls the bootstrap into the graph; Expo's web
>  * serializer drops `getPolyfills`, and `getModulesRunBeforeMainModule` only runs modules the graph already holds.
>  */
Suggested better fix (`inlinePrelude`): Return/forward an input source map from the transformer, or use a prelude insertion that Metro maps correctly, so the prelude can keep its own line and the bootstrap does not have to ride on every module.

### packages/nudge-ui/src/hosts/next/componentSheet.ts
#### Line 60
> /** Written without JSX, so the identity loader leaves it alone. */
Suggested better fix (`createSheetPageSource`): Exclude generated `.nudge/` files in the identity loader or mark generated stubs explicitly, instead of constraining the generated route's source syntax to dodge instrumentation.

### packages/nudge-ui/src/hosts/next/componentSheetPage.tsx
#### Line 28
> // Cleanup runs while the page's own root commits; unmounting the sheet's root synchronously there is a race React warns about.
Suggested better fix (`NextComponentSheet` effect cleanup): Unmount the sheet in a React lifecycle that does not collide with the page root's commit, or use a supported root-unmount ordering, instead of deferring with `setTimeout(unmount, 0)`.

### packages/nudge-ui/src/hosts/next/loader-plugin.cts
#### Line 1
> /** Turbopack runs this through a webpack LoaderRunner compatibility layer: the module itself must be the loader (hence CJS in .cts, `require`, no sourcemap — a map through `this.callback` corrupts Turbopack's pipeline). */
Suggested better fix (loader module entry): Provide a native Turbopack loader entry or supported sourcemap emission path so the webpack compatibility layer does not force CJS, `require`, and sourcemap suppression.

### packages/nudge-ui/src/hosts/next/loader-plugin.cts
#### Line 55
> /** Compilers report canonical resourcePaths while the wrapper's root comes from `process.cwd()`, whose textual form can differ on symlinked paths (macOS /tmp vs /private/tmp); canonicalizing both keeps the sidecar's aggregation key identical. */
Suggested better fix (`canonicalRoot`/`canonicalSourceFile`): Canonicalize the project root once in the wrapper and pass that canonical root to the loader, instead of caching per-loader canonical paths to reconcile `process.cwd()` with compiler paths.

### packages/nudge-ui/src/hosts/next/loader-plugin.cts
#### Line 130
> // Older/Turbopack-subset contexts may expose webpack's legacy `query`.
Suggested better fix (`readOptions`): Normalize loader options through one typed helper or rely on `getOptions()` from the supported Next version, rather than carrying a legacy `query` fallback.

### packages/nudge-ui/src/hosts/next/sidecar.ts
#### Line 152
> // Watchers report REAL paths; on macOS the textual form can differ from root (/tmp -> /private/tmp), so canonicalize once and derive everything from fsRoot.
Suggested better fix (`ensureSidecar`): Canonicalize root at the host boundary and pass canonicalized paths to the sidecar, so watcher and loader paths no longer need this per-entry realpath reconciliation.

### packages/nudge-ui/src/hosts/next/sidecar.ts
#### Line 309
> // fs.watch can report a directory or omit the filename, leaving the source unknown; a bounded rescan is then the only way to stay coherent.
Suggested better fix (`onSettled` watcher batch): Use a watcher that reports changed paths reliably (or track directory mtimes/metadata) so an unknown change does not require a bounded full catalog rescan.

### packages/nudge-ui/src/hosts/next/sidecar.test.ts
#### Line 422
> // QUARANTINED: pre-existing flake that hangs on a settled batch only in the full-suite run; suspect the watcher in project/files.ts.
Suggested better fix (`sidecar` generation/reload test): Fix the watcher race in `project/files.ts` or make settled-batch timing deterministic in the test, then re-enable the skipped test.

### packages/nudge-ui/src/hosts/next/wrapper.ts
#### Line 254
> // Nudge UI carries its own react copy for standalone consumers; without an alias SWC loads both, and two Reacts in one document silently break inspector rendering.
Suggested better fix (`instrumentConfig` React alias): Depend on the host application's React for runtime modules (peer dependency/externalization) instead of shipping a copy and adding SWC alias rules to deduplicate it.

### packages/nudge-ui/src/hosts/next/wrapper.ts
#### Line 290
> // Next 16 removed the webpack CSS pipeline entirely (nextjs.org/docs/messages/built-in-css-disabled); registration stays so Next 15.x works, and the combination is flagged loudly.
Suggested better fix (`instrumentConfig` webpack rules): Gate the webpack CSS rule on the detected Next major or split host config variants per supported Next version, rather than registering a removed pipeline rule and warning about the combination.

### packages/nudge-ui/src/hosts/static/server.ts
#### Line 104
> // fs.watch can omit a filename, so CSS changes cannot be identified by extension: rebuild once per settled batch to keep the manifest coherent before reload.
Suggested better fix (`processSettledChanges`): Watch or poll changed paths so CSS changes can be identified directly, instead of rebuilding the token snapshot for every settled batch because filenames may be missing.

### packages/nudge-ui/src/hosts/vite/vite.ts
#### Line 866
> // React's Vite plugin is also `enforce: "pre"` with no explicit hook order, so hook-level `order: "pre"` is what parses authored TSX before Babel shifts the AST locations data-src depends on.
Suggested better fix (`transform` hook): Make identity source locations independent of transformation order (for example capture them from the authored AST before React Babel transforms) or declare explicit plugin ordering instead of relying on hook-level `pre` precedence.

### packages/nudge-ui/src/hosts/vite/vite.ts
#### Line 1005
> // Tailwind's generator is a pre-transform hook, so this companion stays in Vite's normal group: after every pre plugin regardless of user order, and before Vite's CSS-post wrapper.
Suggested better fix (`transformedCssObserver`): Invoke transformed-CSS observation through an explicit Vite/Tailwind hook or shared pipeline stage rather than depending on plugin-group placement relative to every `pre` plugin.

### packages/nudge-ui/src/project/sourceRevision.ts
#### Line 21
> // Watchers report canonical or as-configured paths depending on the host, so either spelling of the root counts.
Suggested better fix (`createSourceRevision` `observe`): Canonicalize root and watched paths once per host so the revision tracker can compare against one normalized root form instead of testing both spellings.

### packages/nudge-ui/src/project/tokens.ts
#### Line 1
> /** Directory order is discovery evidence only; a walk cannot prove the order a browser applies stylesheets. */
Suggested better fix (`discoverProjectCssArtifacts` / token ordering): Compute stylesheet order from the parsed import graph, as the Vite host does, instead of walking directories and recording discovery order.

### packages/nudge-ui/src/transport/editor.ts
#### Line 193-198
> /**
>  * The editor is served at the application's own URL. Its layout is in style attributes, not a `<style>` element:
>  * Vite's dev HTML transform turns an inline stylesheet into an `html-proxy` module named after the page path, which
>  * resolves to a source file when that path is also a directory with an `index.tsx`, and a JSX plugin then parses
>  * the CSS as script.
>  */
Suggested better fix (`createNudgeUiEditorDocument`): Serve the editor document through a route that bypasses Vite's dev HTML transform (or use an external stylesheet) so its CSS can live in a normal `<style>` or stylesheet without colliding with JSX parsing.

### packages/nudge-ui/src/transport/flows.ts
#### Line 4
> /** Marks a frame's `window.name` as carrying a scenario. Spelled out again in the serialized head script. */
Suggested better fix (`FLOW_SCENARIO_NAME_PREFIX`): Generate the serialized head script from the exported prefix constant (interpolate the constant into the script text) so the literal is not duplicated and cannot drift.

## CSS, component sheet, HTML, and landing

### packages/nudge-ui/src/css/dialects/tailwind.ts
#### Line 182
> /** The generic parser cannot tell authored from generated v4 tokens, so this corrects provenance and editability. */
Suggested better fix (`tailwindV4Relabelling`): record authored-versus-generated provenance while parsing declarations so a post-hoc relabelling contribution is not needed to compensate for the generic parser.

### packages/nudge-ui/src/css/token-inventory/parseStylesheet.test.ts
#### Line 178
> // Documents the trade-off in policy.ts: a component with many custom properties is treated as a theme table.
Suggested better fix (scoped-theme-table false-positive test around `parseStylesheetArtifact`): replace the declaration-count heuristic with an explicit opt-in, such as a selector convention, annotation, or configuration, so large component token blocks are not mistaken for theme tables.

### landing/public/live-demo/player.js
#### Line 5
> // The panel and the page scroll a little; their scrollbars would flash as the landing page scales the frame.
Suggested better fix (`NO_SCROLLBARS`): hide scrollbars in the captured editor page or in the capture fixture itself instead of injecting runtime `!important` styles into both documents.
#### Line 7
> // The toolbar sits a little lower than Nudge's 20px, nearer the frame's bottom edge.
Suggested better fix (`root.append` toolbar override): adjust the toolbar placement in the capture fixture or via a demo layout option rather than monkey-patching `bottom: 8px !important` at runtime.
#### Line 39
> // The demo leaves out the player's progress row, which would show through behind the toolbar.
Suggested better fix (`start`, `doc.head.append`): remove or restyle the progress row before freezing the snapshot instead of hiding it with injected CSS in the player.
#### Line 141-142
> // Holding option while hovering draws Nudge's measurement overlay: alignment guides along the selected element's
> // edges, plus a ruler and label for the gap to the hovered element. Same markup and classes as the real overlay.
Suggested better fix (`drawMeasure`): share the real measurement-overlay markup/renderer with the player or render the actual overlay component instead of duplicating its classes and structure.
#### Line 320
> // Same z-index as the Nudge root, so DOM order decides: after the editor, before the cursor.
Suggested better fix (`agentHost` stacking): define an explicit overlay z-index order or shared stacking manager rather than depending on a matching z-index plus DOM insertion order.
#### Line 420
> // A removed element hides its animations from getAnimations(), so the fade is cancelled through its handle.
Suggested better fix (`reset`, `eyebrowExit`): centralize element exit animations in a helper that tracks and cancels them, or defer removal until animations finish, instead of storing raw animation handles.
#### Line 496
> // The positioner places itself with an inline transform, so the entrance animates `translate` instead.
Suggested better fix (`tokenMenu` entrance animation): separate the positioner's inline transform from animation transforms via a wrapper or CSS variable so the entrance can animate `transform` like the other overlays.
#### Line 543
> // A removed element hides its animations from getAnimations(), so reset cancels them through these handles.
Suggested better fix (`play` eyebrow deletion, `eyebrowExit`): use the same tracked-animation exit helper instead of manually pushing handles for reset to cancel.

### landing/src/components/FeatureBento.tsx
#### Line 120
> // Matches the bubble's CSS reveal: card delay (index 3) plus 1300ms.
Suggested better fix (`commentTypingDelayMs`, `useTypedText`): derive the typing delay from a shared CSS custom property or single timing source used by both CSS and JS instead of duplicating the reveal timing arithmetic.

### landing/src/components/FeatureGrid.css
#### Line 200
> /* Real text the editor demo selects and rewrites (landing e2e double-clicks it). */
Suggested better fix (`.fg-art--text .landing-bento-text-heading`): target this editable demo text through a dedicated data hook and keep e2e selectors on stable test attributes rather than coupling styling reasons to test double-click behavior.

### landing/src/components/LiveDemoFrame.tsx
#### Line 3
> // The Nudge panel on the jukebox browse page is captured at this size by scripts/capture-live-demo.mjs; the frame scales it to fit.
Suggested better fix (`LIVE_DEMO_WIDTH`, `LIVE_DEMO_HEIGHT`): share the capture viewport dimensions between the capture script and the frame, for example via generated metadata in `editor.html` or a shared module, instead of duplicating `1280 × 720`.
#### Line 13-15
> // The showcase animates its width while the page scrolls. The scale is written straight to the frame from the
> // observer, which runs before paint, so it never lags the wrapper; a React state update landed a frame late and
> // left a strip of the wrapper showing down the right edge.
Suggested better fix (`LiveDemoFrame` resize effect): handle the frame scaling in CSS with a container-query-driven transform or a layout effect that does not lag a paint, avoiding imperative per-resize DOM writes that work around late React updates.

### landing/src/hero-depth/depthReveal.ts
#### Line 186-188
> // Set when the canvas's box no longer matches the size the layers were painted at: the drawing buffer would be
> // stretched over the new box and the layers would no longer line up with the DOM, so nothing draws until the
> // repaint lands.
Suggested better fix (`stale`, `markStale` in `startDepthReveal`): repaint or rescale the layer textures synchronously when the box changes, or draw them relative to a stable resolution, instead of blanking the canvas while waiting for an async repaint.

### landing/src/hero-depth/layerTextures.ts
#### Line 2
> // The inspector's --accent (#0086e6, packages/nudge-ui/src/inspector/ui/Foundation.css), so the reveal reads as Nudge.
Suggested better fix (`ACCENT`): read the `--accent` custom property or import a shared design-token value instead of duplicating the RGB literal and inspector file path.

### landing/src/styles.css
#### Line 1
> /* Mirrors packages/nudge-ui/src/inspector/ui/Foundation.css. */
Suggested better fix (`:root` token block): generate or import the landing token sheet from the inspector's `Foundation.css` so the mirrored tokens cannot drift.

## Example: sandbox

### vite.config.ts
#### Line 4
> // Import workspace source directly so Vite's config bundler does not ask Node to run the package's unbundled .ts entry.
Hint: top-level import of `nudgeUi` from `packages/nudge-ui/src/hosts/vite/index.ts`.
Suggested better fix: Export a built or config-bundler-safe entry from the nudge-ui package so the sandbox can import the package specifier instead of reaching into workspace source.

### vite.config.ts
#### Line 16
> // Run after nudge-ui's config hook so workspace aliases take precedence.
Hint: `liveSourcePlugin().config` hook and the `plugins` order in `defineConfig`.
Suggested better fix: Let the plugin merge or override aliases explicitly (or use `enforce` / `configResolved`) so correctness does not depend on plugin list order.

### vite.config.ts
#### Line 58
> // SAFETY: nudgeUi returns Plugin[]; this app accepts it as a PluginOption after the local Vite type mismatch.
Hint: `plugins: [react(), nudgeUi() as PluginOption, liveSourcePlugin()]`.
Suggested better fix: Fix the `nudgeUi` return type to match the Vite config `PluginOption` type so the cast is unnecessary.

### tests/extension-lifecycle.spec.ts
#### Line 146
> // A CDP-triggered click sometimes misses the `activeTab` grant; the failed attempt injected nothing.
Hint: retry loop in the `toggle` fixture helper around `Extensions.triggerAction`.
Suggested better fix: Make the extension activation path reliably retain the `activeTab` grant (or grant the needed permission in the test setup) instead of retrying the click three times and parsing the action title.

### tests/extension-toggle.dev.spec.ts
#### Line 84
> // SAFETY: The injected bundle publishes the callback used by the extension icon.
Hint: inline `window as Window & { __NUDGE_UI_PAGE_INSPECTOR__?: ... }` cast in the `toggle` helper.
Suggested better fix: Declare the injected globals in a shared test `declare global` block so tests do not need inline window casts.

### tests/m2-changes-log.dev.spec.ts
#### Line 27
> // Let the hover transition settle before recording the baseline that revert restores.
Hint: `hover({ position: { x: 1, y: 1 } })` followed by `waitForTimeout(220)`.
Suggested better fix: Disable transitions in the fixture or wait for the transition to finish instead of using a fixed sleep.

### tests/m2-field-visibility.dev.spec.ts
#### Line 19
> // Padding is always shown now, so there is no add button to press.
Hint: conditional click on `padding.locator('[data-test="add-value"]')` in the first test.
Suggested better fix: Remove the stale `add-value` conditional click (and assert the button is absent) since padding is always shown.

### tests/m2-field-visibility.dev.spec.ts
#### Line 122
> // Padding is always shown now, so there is no add button to press.
Hint: duplicate conditional click on `padding.locator('[data-test="add-value"]')` in the pointer-lock release loop.
Suggested better fix: Remove the stale `add-value` conditional click here too, matching the simplified spacing setup.

### tests/m5-dom-mutations.dev.spec.ts
#### Line 144
> // The sandbox demo animates flex changes.
Hint: inline comment on `await page.waitForTimeout(250);` before measuring flex items.
Suggested better fix: Wait for the layout or animation to settle (for example poll the bounding boxes) or disable the demo animation in the test instead of hard sleeping.

## Other examples

### examples/inspector-workbench/src/FixtureTargets.tsx
#### Line 23
> /** Real DOM supplies computed values until the remaining editors accept view models. */
Suggested better fix: In `FixtureTargets`, finish the pending editor view-model work so fixtures can supply computed values directly and this temporary DOM-based path can go away.

### examples/inspector-workbench/src/fixtureDraftPreview.ts
#### Line 6
> /**
>  * Style-only preview of the fixtures' own draft. The fixtures have no frame to project into, so the workbench
>  * writes the draft's CSS itself, into a sheet the outer editor's projection never replaces.
>  */
Suggested better fix: In `installFixtureDraftPreview`, give workbench fixtures a projection target or share the outer editor's draft-projection path so the workbench does not write into a private style sheet that the projection must avoid replacing.

### examples/sandbox-astro/playwright.config.ts
#### Line 29
> // Astro backgrounds dev servers in agent environments; Playwright needs the foreground process to track readiness and shut it down.
Suggested better fix: In `webServer.command`, configure the Astro dev server to run in the foreground for tests without an environment-variable workaround, or move `ASTRO_DEV_BACKGROUND=0` into a dedicated test script or Astro config option.

### examples/sandbox-next/tests/tracer.dev.spec.ts
#### Line 95
> // Let the editor surface finish binding its control handlers.
Suggested better fix: In the raw CSS preview test, replace `page.waitForTimeout(1200)` with a condition that waits for the specific control or readiness state the test needs.

### examples/sandbox-next/tests/tracer.dev.spec.ts
#### Line 98
> // Editors mount asynchronously after selection, so wait for the field, with one re-select retry for cold-start compilation.
Suggested better fix: In the width-field wait below, expose or wait for a deterministic editor-ready or compilation-ready signal instead of catching a timeout and re-selecting the element; apply the same fix to the duplicate wait in the prompt-copy test.

### examples/sandbox-sprinkles/src/sprinkles.css.ts
#### Line 5
> // Sprinkles has no arbitrary alpha modifier; keep named token-backed washes so one value serves background, text, and border.
Suggested better fix: In `colorProperties`, extend the theme/helper API to generate the token-backed alpha variants from the base tokens and alpha values instead of hand-listing every named wash as a workaround for Sprinkles' missing arbitrary alpha modifier.

### examples/sandbox-tailwind-v4/src/tailwind.css
#### Line 143
> /* Kept out of the `.dark` token block: Nudge only reads a scoped rule as a theme table when it holds custom properties alone. */
Suggested better fix: Near `html.dark` in the `@layer base` block, relax Nudge's theme-table detection to allow non-custom-property declarations so `color-scheme` can live in the `.dark` token block instead of being moved out to compensate for the parser.

## Tools, scripts, other packages, and root configs

### packages/chrome-extension/scripts/build.mjs
#### Line 18
> // The bundle comes from nudge-ui's built output, which this build does not rebuild. Stale output would let extension tests pass against old code.
Suggested better fix: In the top-level build script (freshness check before `nudgeUiRoot`), run nudge-ui's build as part of this build or consume its build output through the workspace dependency so the extension build cannot read stale artifacts.

### packages/chrome-extension/src/panelDock.ts
#### Line 101-102
> // Both sides show from the start, so the user sees where the panel can go. Created per drag: React clears its
> // container on mount, so a node kept there could vanish.
Suggested better fix: In `startDrag` (`dropTargets` creation), create the targets outside the shadow container that React clears, or let the panel own the drop targets so they can persist across drags.

#### Line 123
> // The `mouseup` that follows this `pointerup` is still the drag's.
Suggested better fix: In `startDrag` (`end`), explicitly suppress the trailing compatibility mouse event (or capture the pointer / handle release on the drag itself) instead of deferring listener cleanup with `setTimeout`.

