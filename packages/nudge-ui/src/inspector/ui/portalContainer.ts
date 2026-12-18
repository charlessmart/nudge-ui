import { createContext, useContext } from "react";

export function portalContainer(): HTMLElement | ShadowRoot | null {
  if (typeof document === "undefined") return null;
  return document.getElementById("nudge-ui-root")?.shadowRoot ?? document.body;
}

export const PortalContainerContext = createContext<HTMLElement | ShadowRoot | null>(null);

export function usePortalContainer(): HTMLElement | ShadowRoot | null {
  return useContext(PortalContainerContext) ?? portalContainer();
}
