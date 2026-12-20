/** Published by the injected inspector bundle; the extension icon calls it to toggle the inspector. */
declare global {
  interface Window {
    __NUDGE_UI_PAGE_INSPECTOR__?: { toggle(): void };
  }
}

export {};
