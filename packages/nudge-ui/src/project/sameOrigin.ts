import type { IncomingMessage } from "node:http";

function firstValue(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw?.split(",")[0]?.trim() || undefined;
}

/** Same-origin write check; trusts `X-Forwarded-Host` for Next.js rewrites, which cross-site pages cannot set without a preflight. */
export function isSameOriginRequest(request: IncomingMessage): boolean {
  const origin = request.headers.origin;
  if (!origin) return true;
  let originHost: string;
  try { originHost = new URL(origin).host; } catch { return false; }
  const hosts = [request.headers.host, firstValue(request.headers["x-forwarded-host"])];
  return hosts.some((host) => host !== undefined && host === originHost);
}
