import {
  BOOT_GLOBAL,
  CURSOR_IMAGE_BASE_GLOBAL,
  CURSOR_IMAGE_DIRECTORY,
  PANEL_SIDE_KEY,
  parsePanelSide,
  parseFontListMessage,
  parseTabCaptureMessage,
  PAGE_INSPECTOR_GLOBAL,
  siteKeyPrefix,
  systemFontsKey,
  type ExtensionBoot,
  type FontListResult,
  type TabCaptureResult,
} from "./protocol.ts";

const INSPECTOR_BUNDLE = "nudge-ui.js";
const STORAGE_BRIDGE = "storage-bridge.js";

interface InspectorProbe {
  href: string;
  hadInspector: boolean;
}

// executeScript serializes these functions into the page; they cannot close over module values.
function toggleLoadedInspector(handleName: string): InspectorProbe {
  const handle = (window as unknown as Record<string, { toggle(): void } | undefined>)[handleName];
  handle?.toggle();
  return { href: location.href, hadInspector: handle !== undefined };
}

function publishGlobals(globals: Record<string, unknown>): void {
  Object.assign(window, globals);
}

// getURL returns the per-session dynamic ID only for web-accessible files, so resolve a file, not the directory.
function cursorImageBase(): string {
  const file = "design-select.svg";
  return chrome.runtime.getURL(`${CURSOR_IMAGE_DIRECTORY}${file}`).slice(0, -file.length);
}

async function readBoot(origin: string): Promise<ExtensionBoot> {
  const prefix = siteKeyPrefix(origin);
  const fontsKey = systemFontsKey(origin);
  const keys = (await chrome.storage.local.getKeys()).filter((key) => key.startsWith(prefix));
  const stored = await chrome.storage.local.get([...keys, fontsKey, PANEL_SIDE_KEY]);
  const storage: Record<string, string> = {};
  for (const key of keys) {
    const value = stored[key];
    if (typeof value === "string") storage[key.slice(prefix.length)] = value;
  }
  return { storage, systemFontsAllowed: stored[fontsKey] === true, panelSide: parsePanelSide(stored[PANEL_SIDE_KEY]) ?? "right" };
}

async function injectInspector(target: chrome.scripting.InjectionTarget, boot: ExtensionBoot): Promise<void> {
  const globals = { [BOOT_GLOBAL]: boot, [CURSOR_IMAGE_BASE_GLOBAL]: cursorImageBase() };
  // The bridge must listen before the bundle writes; the two worlds load independently.
  await Promise.all([
    chrome.scripting.executeScript({ target, files: [STORAGE_BRIDGE] }),
    chrome.scripting.executeScript({ target, world: "MAIN", func: publishGlobals, args: [globals] }),
  ]);
  await chrome.scripting.executeScript({ target, world: "MAIN", files: [INSPECTOR_BUNDLE] });
}

function noop(): void {}

async function currentDocumentId(tabId: number): Promise<string | undefined> {
  const [current] = await chrome.scripting.executeScript({ target: { tabId }, func: noop, injectImmediately: true }).catch(() => []);
  return current?.documentId;
}

function originOf(href: string | undefined): string | undefined {
  if (!href) return undefined;
  try {
    return new URL(href).origin;
  } catch {
    return undefined;
  }
}

async function toggleInspector(tab: chrome.tabs.Tab & { id: number }): Promise<void> {
  // activeTab exposes the URL on click, so storage is read while the page is probed.
  const tabOrigin = originOf(tab.url);
  const prefetched = tabOrigin ? readBoot(tabOrigin) : undefined;
  prefetched?.catch(() => undefined);
  const [probe] = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, world: "MAIN", func: toggleLoadedInspector, args: [PAGE_INSPECTOR_GLOBAL],
  });
  if (!probe?.result) throw new Error("the page cannot be scripted");
  if (probe.result.hadInspector) return;
  const origin = originOf(probe.result.href);
  if (!origin) throw new Error("the page URL is unavailable");
  const boot = await (origin === tabOrigin && prefetched ? prefetched : readBoot(origin));
  try {
    await injectInspector({ tabId: tab.id, documentIds: [probe.documentId] }, boot);
  } catch (error) {
    if (await currentDocumentId(tab.id) !== probe.documentId) return;
    throw error;
  }
}

async function reportUnavailable(tabId: number, error: unknown): Promise<void> {
  const reason = error instanceof Error ? error.message : String(error);
  await Promise.all([
    chrome.action.setBadgeBackgroundColor({ tabId, color: "#d93025" }),
    chrome.action.setBadgeText({ tabId, text: "!" }),
    chrome.action.setTitle({ tabId, title: `Nudge UI cannot run on this page: ${reason}` }),
  ]);
}

async function clearUnavailable(tabId: number): Promise<void> {
  await Promise.all([
    chrome.action.setBadgeText({ tabId, text: "" }),
    chrome.action.setTitle({ tabId, title: chrome.runtime.getManifest().action?.default_title ?? "Nudge UI" }),
  ]);
}

const tabTasks = new Map<number, Promise<void>>();

function queueTabTask(tabId: number, task: () => Promise<void>): Promise<void> {
  const pending = (tabTasks.get(tabId) ?? Promise.resolve()).catch(() => undefined).then(task);
  tabTasks.set(tabId, pending);
  const remove = (): void => {
    if (tabTasks.get(tabId) === pending) tabTasks.delete(tabId);
  };
  void pending.then(remove, remove);
  return pending;
}

chrome.action.onClicked.addListener((tab) => {
  const tabId = tab.id;
  if (tabId === undefined) return;
  void queueTabTask(tabId, async () => {
    try {
      await toggleInspector({ ...tab, id: tabId });
      await clearUnavailable(tabId);
    } catch (error) {
      await reportUnavailable(tabId, error);
    }
  });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status !== "loading") return;
  void chrome.action.getBadgeText({ tabId }).then((text) => {
    if (text) return clearUnavailable(tabId);
  }).catch(() => undefined);
});

/** Releases the list for an origin only after the user asks there; `fontId` is the CSS family name. */
async function readFontList(origin: string | undefined, asked: boolean): Promise<FontListResult> {
  if (!origin) return { error: "The requesting page has no origin." };
  const key = systemFontsKey(origin);
  if (asked) await chrome.storage.local.set({ [key]: true });
  else if ((await chrome.storage.local.get(key))[key] !== true) return { error: "System fonts have not been requested on this site." };
  try {
    return { families: (await chrome.fontSettings.getFontList()).map((font) => font.fontId) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** Captures the sender's tab only while it is on screen; activeTab access exists only after the user invokes the extension there. */
async function captureSenderTab(tab: chrome.tabs.Tab): Promise<TabCaptureResult> {
  try {
    const [active] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
    if (active?.id !== tab.id) return { error: "The tab is not the one on screen." };
    return { dataUrl: await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" }) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (sender.tab?.id === undefined || sender.frameId !== 0) return;
  if (parseTabCaptureMessage(message)) {
    void captureSenderTab(sender.tab).then(sendResponse);
    return true;
  }
  const fontList = parseFontListMessage(message);
  if (!fontList) return;
  void readFontList(sender.origin, fontList.asked).then(sendResponse);
  return true;
});
