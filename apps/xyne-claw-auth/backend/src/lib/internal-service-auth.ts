/**
 * Service-assertion headers for a call to one of our other services, picked by the
 * target URL's origin: the xyne-claw runtime or Spaces. Never claw-auth itself: it
 * calls its own callbacks as functions (lib/run-callbacks.ts), so a URL of its own here throws.
 * Used where a URL is built at runtime (callbacks, forwards); a fixed target
 * can call serviceAuthHeaders(aud, …) directly.
 */
import { CONFIG } from "../config.js";
import { serviceAuthHeaders, type ServiceName } from "./service-assertion.js";
import { callbackFetch } from "./safe-fetch.js";
import type { CallbackRun } from "./run-callbacks.js";

function origin(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

/**
 * Whether `url` is claw-auth's own: its internal origin, or a /claw/ path on its public one
 * (a shared public host serves Spaces' backend beside claw-auth's /claw).
 */
export function isOwnUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.origin === origin(CONFIG.internalUrl)) return true;
  const shared = [CONFIG.selfUrl, CONFIG.spacesBackendUrl].map(origin);
  return shared.includes(parsed.origin) && parsed.pathname.startsWith("/claw/");
}

/** Which of our services `url` points at, or undefined for anything else. Throws for claw-auth's own. */
export function serviceForUrl(url: string): ServiceName | undefined {
  const o = origin(url);
  if (!o) return undefined;
  if (isOwnUrl(url)) throw new Error(`internal-service-auth: ${o} is claw-auth itself; call the function (lib/run-callbacks.ts)`);
  if (origin(CONFIG.xyneClawUrl) === o) return "xyne-claw";
  if ([CONFIG.spacesInternalUrl, CONFIG.spacesBackendUrl].map(origin).includes(o)) return "xyne-spaces";
  return undefined;
}

/** Assertion headers when `url` is one of our services, signing `body` (exactly as it is sent) if given; {} otherwise (never sign for third parties). */
export function internalServiceHeaders(method: string, url: string, body?: string): Record<string, string> {
  const aud = serviceForUrl(url);
  return aud ? serviceAuthHeaders(aud, method, url, body) : {};
}

export interface CallbackReply {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

/**
 * A run's result or progress POST to the run's callback `url`: a claw-auth URL is the call its
 * route makes, as the run (lib/run-callbacks.ts, loaded on use: it loads the routes); any other
 * target gets it over HTTP, with an assertion when it is one of our services. `headers` go only
 * over HTTP (a run token the target checks).
 */
export async function postRunCallback(
  run: CallbackRun,
  url: string,
  body: unknown,
  opts: { timeoutMs?: number; headers?: Record<string, string>; fetcher?: typeof callbackFetch } = {},
): Promise<CallbackReply> {
  if (isOwnUrl(url)) return (await import("./run-callbacks.js")).postOwnCallback(run, url, body, opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {});
  const send = opts.fetcher ?? callbackFetch;
  const requestBody = JSON.stringify(body);
  return send(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...internalServiceHeaders("POST", url, requestBody), ...(opts.headers ?? {}) },
    body: requestBody,
  }, opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {});
}
