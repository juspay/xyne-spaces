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

export function configOrigins(): string[] {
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
    CONFIG.clawDataPlaneUrl,
    CONFIG.clawEncryptionUrl,
    // TODO(claw-enc): move to the claw encryption service
    CONFIG.encryptionServiceUrl,
    CONFIG.clawMcpUrl,
    // The platform's LiteLLM gateway, research agent, Vespa feed and the admin
    // dashboard's Bitbucket: deployment config, often in-cluster.
    CONFIG.litellmBaseUrl,
    CONFIG.researchAgentBaseUrl,
    CONFIG.vespaFeedEndpoint,
    CONFIG.bitbucketDashboardBaseUrl,
    ...extra,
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
 * A callback or progress URL a run named: a configured internal origin as it is, anything
 * else only when it resolves to a public address (safeFetch).
 */
export function callbackFetch(rawUrl: string, init: RequestInit = {}, opts: SafeFetchOptions = {}): Promise<Response> {
  if (isConfigOrigin(rawUrl)) return internalFetch(rawUrl, init, opts);
  // A Kubernetes service name only resolves inside the cluster: Spaces' own callback
  // targets under another service name (xyne-backend vs xyne-backend-02). Names only,
  // never private IP literals (the metadata address is one).
  if (isClusterServiceName(rawUrl)) return safeFetch(rawUrl, init, { ...opts, allowPrivate: true });
  return safeFetch(rawUrl, init, opts);
}

function isClusterServiceName(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host.endsWith(".svc") || host.endsWith(".svc.cluster.local") || host.endsWith(".cluster.local");
  } catch {
    return false;
  }
}
