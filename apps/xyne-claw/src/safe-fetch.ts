/**
 * Outbound HTTP for the runtime. The lint rule (eslint.config.mjs) refuses a raw `fetch`
 * anywhere else in src/, so every call names what it is calling:
 *
 *   internalFetch   a service the deployment configured (claw-auth, the data plane, the
 *                   vault, the model gateway): only those origins.
 *   callbackFetch   a progress or callback URL a run named: only claw-auth's origins.
 *   providerFetch   a fixed third-party API: https on the provider's own hosts.
 *   publicFetch     a URL a stored config names (a bring-your-own base URL): public https only.
 *   safeFetch       anything else, with the options stated at the call.
 *
 * The address checks live in xyne-claw-shared/mcp/safe-fetch (shared with claw-auth and
 * the MCP service).
 */
import { assertSafeOutboundUrl, configuredFetch, safeFetch, SafeFetchError } from "xyne-claw-shared/mcp/safe-fetch";
import { isAllowedCallbackUrl, LITELLM, SERVER } from "./config.js";
import { proxyConfigured } from "./http-dispatcher.js";

export { safeFetch, SafeFetchError, type SafeFetchErrorCode, type SafeFetchOptions } from "xyne-claw-shared/mcp/safe-fetch";

/** Env vars that name a model endpoint the deployment set (xor.ts, judge-llm.ts). */
const ENDPOINT_ENV = ["LITELLM_URL", "XOR_URL", "OUR_NORMAL_JEV_URL", "OUR_JEV_URL", "XOR_VISION_URL", "JUDGE_LLM_URL"] as const;

const registered = new Set<string>();

function toOrigin(value: string | undefined): string | null {
  if (!value?.trim()) return null;
  try {
    return new URL(value.trim()).origin;
  } catch {
    return null;
  }
}

/** Add an origin this process itself serves (the data plane shim on loopback). */
export function registerInternalOrigin(url: string): void {
  const origin = toOrigin(url);
  if (origin) registered.add(origin);
}

export function configOrigins(): string[] {
  return [
    SERVER.authServiceUrl,
    ...(process.env["XYNE_CLAW_CALLBACK_ORIGINS"] ?? "").split(","),
    SERVER.encryptionUrl,
    SERVER.dataPlaneUrl,
    LITELLM.url,
    ...ENDPOINT_ENV.map((name) => process.env[name]),
    ...registered,
  ]
    .map(toOrigin)
    .filter((origin): origin is string => origin !== null);
}

/** Exact-origin match against the configured services. */
export function isConfigOrigin(rawUrl: string): boolean {
  const candidate = toOrigin(rawUrl);
  return candidate !== null && configOrigins().includes(candidate);
}

/**
 * Fetch a configured service. Refuses any other origin. The reply streams and the caller's
 * signal is the only deadline, as with `fetch`.
 */
export function internalFetch(rawUrl: string, init: RequestInit = {}): Promise<Response> {
  return configuredFetch(rawUrl, init, { origins: configOrigins(), stream: true });
}

/** A progress or callback URL a run named: claw-auth's origins only (config.ts). */
export function callbackFetch(rawUrl: string, init: RequestInit = {}): Promise<Response> {
  if (!isAllowedCallbackUrl(rawUrl)) {
    return Promise.reject(new SafeFetchError("Target is not a callback origin", "not-config-origin", rawUrl));
  }
  return internalFetch(rawUrl, init);
}

/**
 * A call to a fixed third-party API: https on one of the provider's own hosts, through the
 * egress proxy like any other outbound call. These requests carry a token for the provider,
 * so the host must be the provider's.
 */
export async function providerFetch(rawUrl: string, hosts: readonly string[], init: RequestInit = {}): Promise<Response> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SafeFetchError("Invalid URL", "invalid-url", rawUrl);
  }
  if (url.protocol !== "https:") throw new SafeFetchError("Only https is allowed", "blocked-scheme", rawUrl);
  if (url.username || url.password) throw new SafeFetchError("URL carries credentials", "blocked-userinfo", rawUrl);
  const host = url.hostname.toLowerCase();
  if (!hosts.some((allowed) => host === allowed.toLowerCase())) {
    throw new SafeFetchError(`${host} is not one of the provider's hosts`, "blocked-address", rawUrl);
  }
  return fetch(url, init);
}

/**
 * A URL a stored config names: public https only. safeFetch connects to the address it
 * checked; behind an egress proxy the pod cannot dial out itself, so the address is checked
 * here, the proxy connects, and a redirect is returned, not followed.
 */
export async function publicFetch(rawUrl: string, init: RequestInit = {}): Promise<Response> {
  if (!proxyConfigured()) return safeFetch(rawUrl, init, { stream: true });
  const url = await assertSafeOutboundUrl(rawUrl);
  return fetch(url, { ...init, redirect: "manual" });
}
