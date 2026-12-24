/**
 * SSRF-safe fetch lives in xyne-claw-shared/mcp/safe-fetch (shared with the MCP
 * service). This module adds the fetches bound to claw-auth's configured origins.
 */
import {
  safeFetch,
  SafeFetchError,
  type SafeFetchOptions,
} from "xyne-claw-shared/mcp/safe-fetch";
import { CONFIG } from "../config.js";

export {
  assertSafeOutboundUrl,
  isAllowlistedPrivateOrigin,
  privateOrigins,
  safeFetch,
  SafeFetchError,
  type SafeFetchErrorCode,
  type SafeFetchOptions,
} from "xyne-claw-shared/mcp/safe-fetch";

function toOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function callbackUrls(): string[] {
  const extra = (process.env["CLUSTER_CALLBACK_ORIGINS"] ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return [
    CONFIG.selfUrl,
    CONFIG.internalUrl,
    CONFIG.xyneClawUrl,
    CONFIG.spacesInternalUrl,
    CONFIG.spacesBackendUrl,
    ...extra,
  ];
}

export function configOrigins(): string[] {
  return [
    ...callbackUrls(),
    CONFIG.clawDataPlaneUrl,
    CONFIG.clawEncryptionUrl,
    // TODO(claw-enc): move to the claw encryption service
    CONFIG.encryptionServiceUrl,
    // The platform's LiteLLM gateway, research agent, Vespa feed and the admin
    // dashboard's Bitbucket: deployment config, often in-cluster.
    CONFIG.litellmBaseUrl,
    CONFIG.researchAgentBaseUrl,
    CONFIG.vespaFeedEndpoint,
    CONFIG.bitbucketDashboardBaseUrl,
    // The python agent's /transcribe-audio (surfaces/messaging/transcribe.ts).
    CONFIG.pythonAgentUrl,
  ]
    .map(toOrigin)
    .filter((origin): origin is string => origin !== null);
}

/** Exact-origin match against the configured internal services. */
export function isConfigOrigin(rawUrl: string): boolean {
  const candidate = toOrigin(rawUrl);
  return candidate !== null && configOrigins().includes(candidate);
}

/**
 * Fetch a config-derived internal URL. Refuses anything not on a config origin.
 * Callers add their own service assertion (lib/service-assertion.ts).
 */
export async function internalFetch(
  rawUrl: string,
  init: RequestInit = {},
  opts: SafeFetchOptions = {},
): Promise<Response> {
  if (!isConfigOrigin(rawUrl)) {
    throw new SafeFetchError("Target is not a configured internal origin", "not-config-origin", rawUrl);
  }
  return safeFetch(rawUrl, init, { ...opts, allowPrivate: true });
}

/**
 * A call to a fixed third-party API, or to a URL that API handed back (a media link, a next
 * page): https on one of the provider's own hosts, through the egress proxy like any other
 * outbound call (boot/egress-proxy.ts; safeFetch pins its own connection and would skip it).
 * These requests carry our token for the provider, so the host must be the provider's.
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

// Spaces advertises either backend service name in the same Kubernetes namespace.
export function spacesServiceOrigin(origin: string): string {
  return origin.replace(/^(https?:\/\/xyne-backend)(?:-02)?(\.[\w-]+\.svc)(?:\.cluster\.local)?(:\d+)?$/, "$1$2$3");
}

/** Run results go to configured callback services or to public destinations. */
export async function callbackFetch(rawUrl: string, init: RequestInit = {}, opts: SafeFetchOptions = {}): Promise<Response> {
  const origin = toOrigin(rawUrl);
  const internal = origin !== null && callbackUrls().some((url) => {
    const base = toOrigin(url);
    if (base === origin) return true;
    if (!base || (url !== CONFIG.spacesInternalUrl && url !== CONFIG.spacesBackendUrl)) return false;
    return spacesServiceOrigin(base) === spacesServiceOrigin(origin);
  });
  // Private access is for the named destination only.
  if (internal) return safeFetch(rawUrl, init, { ...opts, allowPrivate: true, maxRedirects: 0 });
  if (origin && /\.(?:svc|cluster\.local)$/.test(new URL(rawUrl).hostname)) {
    throw new SafeFetchError("Target is not a configured callback service", "not-config-origin", rawUrl);
  }
  return safeFetch(rawUrl, init, { ...opts, allowPrivate: false });
}
