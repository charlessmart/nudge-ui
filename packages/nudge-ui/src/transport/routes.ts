/** A host must not serve project files here. */
export const NUDGE_UI_ROUTE_PREFIX = "/__nudge_ui__/";

export const NUDGE_UI_MANIFEST_PATH = `${NUDGE_UI_ROUTE_PREFIX}manifest`;
export const NUDGE_UI_CLIENT_PATH = `${NUDGE_UI_ROUTE_PREFIX}client.mjs`;
export const NUDGE_UI_EDITOR_PATH = `${NUDGE_UI_ROUTE_PREFIX}editor`;
export const NUDGE_UI_RELOAD_PATH = `${NUDGE_UI_ROUTE_PREFIX}reload`;
export const NUDGE_UI_ARTIFACTS_PATH = `${NUDGE_UI_ROUTE_PREFIX}artifacts`;
export const NUDGE_UI_COMPONENTS_PATH = `${NUDGE_UI_ROUTE_PREFIX}components`;

/** The hash can change without the sheet loading again. */
export function componentSheetPath(componentId: string): string {
  return `${NUDGE_UI_COMPONENTS_PATH}#${encodeURIComponent(componentId)}`;
}

/** The component a sheet shows. A link to a sheet can also have it as a parameter. */
export function componentOfSheet({ hash, search }: Pick<URL, "hash" | "search">): string | null {
  if (hash.length > 1) {
    try { return decodeURIComponent(hash.slice(1)); } catch { return null; }
  }
  return new URLSearchParams(search).get("component");
}

export const NUDGE_UI_LIBRARY_PATH = `${NUDGE_UI_ROUTE_PREFIX}library`;
/** Asks the host to read the components the app has not loaded. */
export const NUDGE_UI_READ_COMPONENTS_PATH = `${NUDGE_UI_LIBRARY_PATH}/components`;
/** Lists the T3 Code chats of this project, and sends to one. */
export const NUDGE_UI_T3_PATH = `${NUDGE_UI_ROUTE_PREFIX}t3`;
export const NUDGE_UI_FLOWS_PATH = `${NUDGE_UI_ROUTE_PREFIX}flows`;
export const NUDGE_UI_FLOW_SNAPSHOTS_PATH = `${NUDGE_UI_FLOWS_PATH}/snapshots`;
export const NUDGE_UI_MOUNT_ID = "nudge-ui-root";

export const NUDGE_UI_EDITOR_QUERY_PARAM = "nudge-ui";

export const NUDGE_UI_ON_QUERY_VALUE = "on";
export const NUDGE_UI_OFF_QUERY_VALUE = "off";

export const NUDGE_UI_EDITOR_QUERY_VALUE = NUDGE_UI_ON_QUERY_VALUE;

export const NUDGE_UI_LEGACY_EDITOR_QUERY_VALUE = "editor";

export const NUDGE_UI_DIRECT_QUERY_PARAM = "__nudge_ui_direct";

export function isReservedNudgeUiRoute(pathname: string): boolean {
  return pathname === NUDGE_UI_ROUTE_PREFIX.slice(0, -1)
    || pathname.startsWith(NUDGE_UI_ROUTE_PREFIX);
}
