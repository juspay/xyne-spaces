/**
 * Service-assertion headers for a call to one of our own services, picked by the
 * target URL's origin: claw-auth itself, the xyne-claw runtime, or Spaces.
 * Used where a URL is built at runtime (callbacks, forwards); a fixed target
 * can call serviceAuthHeaders(aud, …) directly.
 */
import { CONFIG } from "../config.js";
import { serviceAuthHeaders, type ServiceName } from "./service-assertion.js";
import { mintSessionToken } from "./session-tokens.js";

function origin(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

/** Which of our services `url` points at, or undefined for anything else. */
export function serviceForUrl(url: string): ServiceName | undefined {
  const o = origin(url);
  if (!o) return undefined;
  if ([CONFIG.internalUrl, CONFIG.selfUrl].map(origin).includes(o)) return "xyne-claw-auth";
  if (origin(CONFIG.xyneClawUrl) === o) return "xyne-claw";
  if ([CONFIG.spacesInternalUrl, CONFIG.spacesBackendUrl].map(origin).includes(o)) return "xyne-spaces";
  return undefined;
}

/** Assertion headers when `url` is one of our services; {} otherwise (never sign for third parties). */
export function internalServiceHeaders(method: string, url: string): Record<string, string> {
  const aud = serviceForUrl(url);
  return aud ? serviceAuthHeaders(aud, method, url) : {};
}

/**
 * A run's result or progress POST that claw-auth (or its local harness relay) sends itself: the
 * assertion, and, to claw-auth only, the run's own session token, which the result routes
 * require (require-auth.ts requireResultToken). Minted per call, so it never expires mid-run.
 */
export function runCallbackHeaders(run: { sessionId: string; userId: string; agentSlug?: string | null }, url: string): Record<string, string> {
  const token = serviceForUrl(url) === "xyne-claw-auth"
    ? mintSessionToken({ sessionId: run.sessionId, userId: run.userId, ...(run.agentSlug ? { agentSlug: run.agentSlug } : {}), ttlSeconds: 3600 })
    : undefined;
  return { "Content-Type": "application/json", ...internalServiceHeaders("POST", url), ...(token ? { "x-session-token": token } : {}) };
}
