/** A host must not serve project files here. */
export const NUDGE_UI_ROUTE_PREFIX = "/__nudge_ui__/";

export const NUDGE_UI_MANIFEST_PATH = `${NUDGE_UI_ROUTE_PREFIX}manifest`;
export const NUDGE_UI_CLIENT_PATH = `${NUDGE_UI_ROUTE_PREFIX}client.mjs`;
/** Pure controller document that hosts the editor chrome. */
export const NUDGE_UI_EDITOR_PATH = `${NUDGE_UI_ROUTE_PREFIX}editor`;
/** Server-sent events announcing settled project changes. */
export const NUDGE_UI_RELOAD_PATH = `${NUDGE_UI_ROUTE_PREFIX}reload`;
/** Project-local HTML iterations created by unlinking a Canvas frame. */
export const NUDGE_UI_ARTIFACTS_PATH = `${NUDGE_UI_ROUTE_PREFIX}artifacts`;
/** Dev-only sticker sheet rendering one component; select it with `?component=<componentId>`. */
export const NUDGE_UI_COMPONENTS_PATH = `${NUDGE_UI_ROUTE_PREFIX}components`;
/** Which library components the user hid or restored, saved in the project as `.nudge/library.json` so it can be committed and shared. */
export const NUDGE_UI_LIBRARY_PATH = `${NUDGE_UI_ROUTE_PREFIX}library`;
/** Agent-written flows from `nudge/flows`, and the replay results the browser reports back. */
export const NUDGE_UI_FLOWS_PATH = `${NUDGE_UI_ROUTE_PREFIX}flows`;
/** Static captures of flow states, served as `<flowId>/<stateId>` documents the Canvas shows instead of live frames. */
export const NUDGE_UI_FLOW_SNAPSHOTS_PATH = `${NUDGE_UI_FLOWS_PATH}/snapshots`;
export const NUDGE_UI_MOUNT_ID = "nudge-ui-root";

/** Query marker that presents an application route through the editor shell. */
export const NUDGE_UI_EDITOR_QUERY_PARAM = "nudge-ui";

/** Public `nudge-ui` values that open the editor or keep the plain app for one browser tab. */
export const NUDGE_UI_ON_QUERY_VALUE = "on";
export const NUDGE_UI_OFF_QUERY_VALUE = "off";

/** The editor document is served for the same public value that opens it. */
export const NUDGE_UI_EDITOR_QUERY_VALUE = NUDGE_UI_ON_QUERY_VALUE;

/** Older editor links stay readable; new links never write this value. */
export const NUDGE_UI_LEGACY_EDITOR_QUERY_VALUE = "editor";

/** Internal alias of `nudge-ui=off` kept for existing direct-view links. */
export const NUDGE_UI_DIRECT_QUERY_PARAM = "__nudge_ui_direct";

export function isReservedNudgeUiRoute(pathname: string): boolean {
  return pathname === NUDGE_UI_ROUTE_PREFIX.slice(0, -1)
    || pathname.startsWith(NUDGE_UI_ROUTE_PREFIX);
}
