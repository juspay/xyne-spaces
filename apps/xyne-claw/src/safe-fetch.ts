/**
 * Outbound HTTP for the runtime. The lint rule (eslint.config.mjs) refuses a raw `fetch`
 * anywhere else in src/, so every call names what it is calling:
 *
 *   internalFetch   a service the deployment configured (claw-auth, the data plane, the
 *                   vault, the model gateway): only those origins.
 *   gatewayFetch    the model gateway only.
 *   callbackFetch   a progress or callback URL a run named: only claw-auth's origins.
 *   providerFetch   a fixed third-party API: https on the provider's own hosts.
 *   publicFetch     a URL a stored config names (a bring-your-own base URL): public https only.
 *   safeFetch       anything else, with the options stated at the call.
 *
 * The address checks live in xyne-claw-shared/mcp/safe-fetch (shared with claw-auth and
 * the MCP service); providerFetch and publicFetch in xyne-claw-shared/mcp/outbound (shared
 * with the shared tools, which run in this process).
 */
import { followChecked, serviceFetch } from "xyne-claw-shared/mcp/outbound";
import { configuredFetch, SafeFetchError } from "xyne-claw-shared/mcp/safe-fetch";
import { isAllowedCallbackUrl, LITELLM, SERVER } from "./config.js";

export { providerFetch, publicFetch } from "xyne-claw-shared/mcp/outbound";
export { safeFetch, SafeFetchError, type SafeFetchErrorCode, type SafeFetchOptions } from "xyne-claw-shared/mcp/safe-fetch";

/** Env vars that name a model endpoint the deployment set (xor.ts, judge-llm.ts). */
const ENDPOINT_ENV = ["LITELLM_URL", "XOR_URL", "OUR_NORMAL_JEV_URL", "OUR_JEV_URL", "XOR_VISION_URL", "JUDGE_LLM_URL"] as const;

const registered = new Set<string>();

function toOrigin(value: string | undefined): string | null {
  if (!value?.trim()) return null;
  try {
    const url = new URL(value.trim());
    // A value with no scheme ("host:4000") parses with the opaque origin "null".
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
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

/**
 * Fetch a configured service. Refuses any other origin, on a redirect too. The reply
 * streams and the caller's signal is the only deadline, as with `fetch`.
 */
export function internalFetch(rawUrl: string, init: RequestInit = {}): Promise<Response> {
  return serviceFetch(configOrigins(), rawUrl, init);
}

/** The model gateway (LITELLM_URL) and nothing else: for a base URL a caller passed. */
export function isGatewayOrigin(rawUrl: string): boolean {
  const origin = toOrigin(rawUrl);
  return origin !== null && origin === toOrigin(LITELLM.url);
}

/** Fetch the model gateway. Refuses any other origin, the other configured services included. */
export function gatewayFetch(rawUrl: string, init: RequestInit = {}): Promise<Response> {
  return serviceFetch([LITELLM.url], rawUrl, init);
}

/** A progress or callback URL a run named: claw-auth's origins only (config.ts), on a redirect too. */
export function callbackFetch(rawUrl: string, init: RequestInit = {}): Promise<Response> {
  return followChecked(rawUrl, init, (url, hop) => {
    if (!isAllowedCallbackUrl(url)) {
      return Promise.reject(new SafeFetchError("Target is not a callback origin", "not-config-origin", url));
    }
    return configuredFetch(url, hop, { origins: [url], stream: true, maxRedirects: 0 });
  });
}
