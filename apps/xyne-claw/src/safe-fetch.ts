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

const MAX_REDIRECTS = 5;

/**
 * Follow redirects by hand: `send` makes one request, checks its own target and returns a
 * redirect instead of following it, so every hop passes the same check as the first. A hop
 * to another origin keeps only the content headers (no token follows it).
 */
async function followChecked(rawUrl: string, init: RequestInit, send: (url: string, init: RequestInit) => Promise<Response>): Promise<Response> {
  let url = rawUrl;
  let next = init;
  for (let hops = 0; ; hops++) {
    const res = await send(url, next);
    const location = res.status >= 300 && res.status < 400 && res.status !== 304 ? res.headers.get("location") : null;
    if (!location) return res;
    await res.body?.cancel().catch(() => undefined);
    if (hops >= MAX_REDIRECTS) throw new SafeFetchError("Too many redirects", "too-many-redirects", url);
    let target: URL;
    try {
      target = new URL(location, url);
    } catch {
      throw new SafeFetchError("Redirect to an invalid URL", "invalid-url", url);
    }
    if (target.origin !== new URL(url).origin) {
      const kept = new Headers();
      new Headers(next.headers).forEach((value, name) => {
        if (name === "content-type" || name === "accept") kept.set(name, value);
      });
      next = { ...next, headers: kept };
    }
    const method = (next.method ?? "GET").toUpperCase();
    if ((res.status === 303 && method !== "HEAD") || ((res.status === 301 || res.status === 302) && method === "POST")) {
      const { body: _body, ...rest } = next;
      next = { ...rest, method: "GET" };
    }
    url = target.toString();
  }
}

/**
 * Fetch a configured service. Refuses any other origin, on a redirect too. The reply
 * streams and the caller's signal is the only deadline, as with `fetch`.
 */
export function internalFetch(rawUrl: string, init: RequestInit = {}): Promise<Response> {
  return originFetch(rawUrl, init, configOrigins());
}

/** Fetch `rawUrl` when it, and every redirect from it, is on one of `origins`. */
function originFetch(rawUrl: string, init: RequestInit, origins: ReadonlyArray<string | undefined>): Promise<Response> {
  return followChecked(rawUrl, init, (url, hop) => configuredFetch(url, hop, { origins, stream: true, maxRedirects: 0 }));
}

/** The model gateway (LITELLM_URL) and nothing else: for a base URL a caller passed. */
export function isGatewayOrigin(rawUrl: string): boolean {
  const origin = toOrigin(rawUrl);
  return origin !== null && origin === toOrigin(LITELLM.url);
}

/** Fetch the model gateway. Refuses any other origin, the other configured services included. */
export function gatewayFetch(rawUrl: string, init: RequestInit = {}): Promise<Response> {
  return originFetch(rawUrl, init, [LITELLM.url]);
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

/**
 * A call to a fixed third-party API: https on one of the provider's own hosts, through the
 * egress proxy like any other outbound call. These requests carry a token for the provider,
 * so the host must be the provider's; a redirect is refused, not followed.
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
  return fetch(url, { ...init, redirect: "error" });
}

/**
 * Set (to "true") only where the egress proxy itself refuses private and metadata
 * destinations. publicFetch then sends a name the pod cannot resolve and lets the proxy decide.
 */
function proxyChecksDestinations(): boolean {
  return process.env["XYNE_CLAW_EGRESS_PROXY_CHECKS_DESTINATIONS"] === "true";
}

/**
 * A URL a stored config names: public https only, on every redirect too. safeFetch connects
 * to the address it checked. Behind an egress proxy the pod cannot dial out itself: the URL
 * and the addresses its name resolves to are checked here, then the proxy resolves and
 * connects. A name the pod cannot resolve is refused, unless the deployment states that the
 * proxy checks destinations (it is then the only check on the address).
 */
export function publicFetch(rawUrl: string, init: RequestInit = {}): Promise<Response> {
  if (!proxyConfigured()) return safeFetch(rawUrl, init, { stream: true });
  return followChecked(rawUrl, init, async (url, hop) => {
    await assertSafeOutboundUrl(url).catch((err: unknown) => {
      // The URL itself was still checked (scheme, credentials, literal addresses).
      if (!(proxyChecksDestinations() && err instanceof SafeFetchError && err.code === "dns")) throw err;
    });
    return fetch(url, { ...hop, redirect: "manual" });
  });
}
