export const BOOT_GLOBAL = "__NUDGE_UI_EXTENSION__";
export const PAGE_INSPECTOR_GLOBAL = "__NUDGE_UI_PAGE_INSPECTOR__";
export const INSPECTOR_ROOT_ID = "nudge-ui-root";
export const CURSOR_IMAGE_BASE_GLOBAL = "__NUDGE_UI_CURSOR_IMAGE_BASE__";
export const CURSOR_IMAGE_DIRECTORY = "cursors/";
export const STORAGE_WRITE_EVENT = "nudge-ui:storage-write";
export const STORAGE_READ_EVENT = "nudge-ui:storage-read";
export const STORAGE_READ_RESPONSE_EVENT = "nudge-ui:storage-read-response";
export const FONT_LIST_REQUEST_EVENT = "nudge-ui:font-list-request";
export const FONT_LIST_RESPONSE_EVENT = "nudge-ui:font-list-response";
export const FONT_LIST_MESSAGE = "nudge-ui:font-list";
export const TAB_CAPTURE_REQUEST_EVENT = "nudge-ui:tab-capture-request";
export const TAB_CAPTURE_RESPONSE_EVENT = "nudge-ui:tab-capture-response";
export const TAB_CAPTURE_MESSAGE = "nudge-ui:tab-capture";
export const PANEL_SIDE_WRITE_EVENT = "nudge-ui:panel-side-write";
export const PANEL_SIDE_KEY = "panel-side";

export type PanelSide = "left" | "right";

export function parsePanelSide(value: unknown): PanelSide | null {
  return value === "left" || value === "right" ? value : null;
}

export interface ExtensionBoot {
  storage: Record<string, string>;
  systemFontsAllowed?: boolean;
  panelSide?: PanelSide;
}

export interface StorageWrite {
  key: string;
  value: string | null;
}

export interface StorageReadResponse {
  id: number;
  values?: Record<string, string>;
  error?: string;
}

export function siteKeyPrefix(origin: string): string {
  return `site:${origin}|`;
}

/** Font consent is a separate key because the page can write `site:` keys through the bridge. */
export function systemFontsKey(origin: string): string {
  return `system-fonts:${origin}`;
}

/** True when the bridge saw a trusted click or Enter on the "Show system fonts" row, recording consent for that origin. */
export interface FontListMessage {
  type: typeof FONT_LIST_MESSAGE;
  asked: boolean;
}

export type FontListResult = { families: string[] } | { error: string };

export interface FontListResponse {
  id: number;
  families?: string[];
  error?: string;
}

export interface TabCaptureMessage {
  type: typeof TAB_CAPTURE_MESSAGE;
}

export type TabCaptureResult = { dataUrl: string } | { error: string };

export interface TabCaptureResponse {
  id: number;
  dataUrl?: string;
  error?: string;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function parseJsonRecord(detail: unknown): Record<string, unknown> | null {
  if (typeof detail !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(detail);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function parseStorageWrite(detail: unknown): StorageWrite | null {
  const parsed = parseJsonRecord(detail);
  if (!parsed || typeof parsed.key !== "string") return null;
  const { value } = parsed;
  if (value !== null && typeof value !== "string") return null;
  return { key: parsed.key, value };
}

export function parseStorageReadResponse(detail: unknown): StorageReadResponse | null {
  const parsed = parseJsonRecord(detail);
  if (!parsed || typeof parsed.id !== "number") return null;
  const { values, error } = parsed;
  if (values !== undefined && !isStringRecord(values)) return null;
  if (error !== undefined && typeof error !== "string") return null;
  return { id: parsed.id, ...(values === undefined ? {} : { values }), ...(error === undefined ? {} : { error }) };
}

export function parseFontListMessage(value: unknown): FontListMessage | null {
  if (!isRecord(value) || value.type !== FONT_LIST_MESSAGE || typeof value.asked !== "boolean") return null;
  return { type: FONT_LIST_MESSAGE, asked: value.asked };
}

export function parseFontListResult(value: unknown): FontListResult | null {
  if (!isRecord(value)) return null;
  if (isStringArray(value.families)) return { families: value.families };
  return typeof value.error === "string" ? { error: value.error } : null;
}

export function parseFontListResponse(detail: unknown): FontListResponse | null {
  const parsed = parseJsonRecord(detail);
  if (!parsed || typeof parsed.id !== "number") return null;
  const { families, error } = parsed;
  if (families !== undefined && !isStringArray(families)) return null;
  if (error !== undefined && typeof error !== "string") return null;
  return { id: parsed.id, ...(families === undefined ? {} : { families }), ...(error === undefined ? {} : { error }) };
}

export function parseTabCaptureMessage(value: unknown): TabCaptureMessage | null {
  return isRecord(value) && value.type === TAB_CAPTURE_MESSAGE ? { type: TAB_CAPTURE_MESSAGE } : null;
}

function isPngDataUrl(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("data:image/png;base64,");
}

export function parseTabCaptureResult(value: unknown): TabCaptureResult | null {
  if (!isRecord(value)) return null;
  if (isPngDataUrl(value.dataUrl)) return { dataUrl: value.dataUrl };
  return typeof value.error === "string" ? { error: value.error } : null;
}

export function parseTabCaptureResponse(detail: unknown): TabCaptureResponse | null {
  const parsed = parseJsonRecord(detail);
  if (!parsed || typeof parsed.id !== "number") return null;
  const { dataUrl, error } = parsed;
  if (dataUrl !== undefined && !isPngDataUrl(dataUrl)) return null;
  if (error !== undefined && typeof error !== "string") return null;
  return { id: parsed.id, ...(dataUrl === undefined ? {} : { dataUrl }), ...(error === undefined ? {} : { error }) };
}
