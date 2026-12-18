import { createContext, useContext } from "react";

export function portalContainer(): HTMLElement | ShadowRoot | null {
  return document.querySelector<HTMLElement>(".workbench-preview");
}

export const PortalContainerContext = createContext<HTMLElement | ShadowRoot | null>(null);

export function usePortalContainer(): HTMLElement | ShadowRoot | null {
  return useContext(PortalContainerContext) ?? portalContainer();
}
