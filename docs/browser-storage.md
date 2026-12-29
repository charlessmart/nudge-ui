# Browser storage and session data

Nudge UI's inspector runs in development builds and uses origin-scoped
`localStorage` for local editing state. `localStorage` is
readable by any script running on the same origin; it is not an encrypted
credential store. Do not use the inspector on pages that contain sensitive data
or untrusted scripts.

## Stored keys

| Key | Contents | Lifetime |
| --- | --- | --- |
| `nudge-ui:<project-id>:v17` | Current Canvas and inspector state, including cards, camera state, canvas mode and presentation, the focused frame, clipboard handoff fingerprints, the IDs of the `.nudge/artifacts` frames the Canvas has already seen, so only new ones are placed on it, and the places of unlinked frames and flows that are hidden or whose file is gone. It contains no change records; pending edits live in the draft store (`nudge-ui-drafts:<project-id>:v2`). Only this schema is read; older versioned keys are not migrated. | Until the session is cleared or site data is removed. |
| `nudge-ui-drafts:<project-id>:v2` | Pending draft edits — ordinary and structural changes, and each draft's revision — for drafts with pending changes only. Only this schema is read; older versioned keys are not migrated. | Until the session is cleared or site data is removed. |
| `nudge-ui:<project-id>:lease` | The current workspace owner ID and heartbeat timestamps. | The lease expires after 15 seconds without a heartbeat and is removed when released. |
| `nudge-ui:<project-id>:prompt-settings` | Custom instructions used when generating prompts. | Until overwritten or site data is removed. |
| `nudge-ui:collapsed` | Which sidebar sections and folders are folded. | Until overwritten or site data is removed. |

Sketch marks are not stored. They live in memory in the page and are lost on
reload. The screenshot button copies the marked-up page to the clipboard and keeps
no copy of it.

Opening the editor, through the floating button or `?nudge-ui=on`, sets
`nudge-ui:forced-tab` in `sessionStorage`; **Close Nudge** sets
`nudge-ui:direct-tab` and clears the other. These tab-scoped flags keep the
choice across navigation after the URL marker is gone, and last until the tab
closes or the key is removed. Explicit editor URLs and renderer frames still
enter their assigned roles.

## Clear stored data

Use the inspector's session-clear control to remove durable editing state. To
clear a project's records manually from that project's origin, run:

```js
const projectId = "my-app";

localStorage.removeItem(`nudge-ui:${projectId}:v17`);
localStorage.removeItem(`nudge-ui-drafts:${projectId}:v2`);
localStorage.removeItem(`nudge-ui:${projectId}:lease`);
localStorage.removeItem(`nudge-ui:${projectId}:prompt-settings`);
localStorage.removeItem("nudge-ui:collapsed");
```

The inspector validates the schema identifier and every current durable record
before restoring a session. If the current key contains malformed data or an
unsupported schema version, the inspector discards that session and starts
empty. Older versioned keys are ignored rather than migrated or cleaned up.
Incompatible upgrades therefore lose the stored session; reverting the code
does not recover data that was discarded.

Avoid `localStorage.clear()` unless you intend to remove storage belonging to
the host application as well.
