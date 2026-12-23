/** `crypto.randomUUID` exists on https and on localhost only. Local apps also run on plain http, under a host name of their own. */
export function createUniqueId(): string {
  return crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
