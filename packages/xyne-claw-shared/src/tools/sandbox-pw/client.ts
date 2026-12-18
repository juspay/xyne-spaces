/**
 * Per-conversation cache of MCP clients for the @playwright/mcp server that
 * runs inside the user's sandbox, next to the chromium it drives.
 *
 * Architecture:
 *
 *   xyne-claw process
 *     │
 *     ├─ getOrSpawnSandboxPwClient(storeKey, ctx) — discovers session.id
 *     │   via getSandboxSession(storeKey), then via session.request('/services')
 *     │   learns the playwright-mcp port (8931; the sandbox entrypoint starts
 *     │   it against loopback chromium :9222).
 *     │
 *     └─ MCP over streamable HTTP: POST/GET/DELETE <router>/mcp with
 *         X-Sandbox-ID / X-Sandbox-Namespace / X-Sandbox-Port: 8931. The
 *         sandbox-router forwards to the sandbox pod. Nothing browser-related
 *         runs in the xyne-claw pod.
 *
 * Cache keyed by storeKey (`<userId>_<conversationId>_<agentSlug>`). On stale-session
 * detection (cached.sessionId !== current session.id), we evict + reconnect.
 *
 * Process exit: SIGTERM/SIGINT cleanup closes every cached client. We
 * deliberately do NOT register `uncaughtException`/`unhandledRejection`
 * handlers — the kata-sdk's earlier mistake of doing that destroyed every
 * live SandboxClaim on any unrelated rejection (e.g. a worktree git fetch),
 * causing minutes-long claim churn.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { getSandboxSession } from "../sandbox/tools.js";

import { createLogger } from "../../logger.js";
const log = createLogger("client");

interface SandboxPwCacheEntry {
  client: Client;
  transport: StreamableHTTPClientTransport;
  sessionId: string;
  lastUsedAt: number;
}

const CACHE = new Map<string, SandboxPwCacheEntry>();
const INFLIGHT = new Map<string, Promise<SandboxPwClientResult>>();

const IDLE_TTL_MS = Number(process.env["SANDBOX_PW_IDLE_TTL_MS"]) > 0 ? Number(process.env["SANDBOX_PW_IDLE_TTL_MS"]) : 15 * 60_000;
const SWEEP_INTERVAL_MS = 60_000;

let sweeperStarted = false;
function startIdleSweeperOnce(): void {
  if (sweeperStarted) return;
  sweeperStarted = true;
  setInterval(() => {
    const cutoff = Date.now() - IDLE_TTL_MS;
    for (const [storeKey, entry] of CACHE) {
      if (entry.lastUsedAt < cutoff) {
        log.info(`[sandbox-pw:${entry.sessionId.slice(0, 8)}] closing idle playwright-mcp client for ${storeKey}`);
        evict(storeKey);
      }
    }
  }, SWEEP_INTERVAL_MS).unref();
}

let signalHandlersInstalled = false;
function installSignalHandlersOnce(): void {
  if (signalHandlersInstalled) return;
  signalHandlersInstalled = true;
  const cleanup = (): void => {
    for (const [, entry] of CACHE) {
      try { void entry.client.close(); } catch { /* ignore */ }
      try { void entry.transport.close(); } catch { /* ignore */ }
    }
    CACHE.clear();
  };
  process.once("SIGTERM", cleanup);
  process.once("SIGINT", cleanup);
}

function evict(storeKey: string): void {
  const entry = CACHE.get(storeKey);
  if (!entry) return;
  try { void entry.client.close(); } catch { /* ignore */ }
  try { void entry.transport.close(); } catch { /* ignore */ }
  CACHE.delete(storeKey);
}

export type SandboxPwClientResult =
  | { ok: true; client: Client; sessionId: string }
  | { ok: false; error: string };

/**
 * Discover the playwright-mcp port via the sandbox's `/services` endpoint and
 * connect (or return the cached) MCP client to it through the sandbox-router.
 * Idempotent per storeKey; reconnects if the underlying sandbox session has
 * changed.
 */
export async function getOrSpawnSandboxPwClient(
  storeKey: string,
  routerUrl: string,
): Promise<SandboxPwClientResult> {
  installSignalHandlersOnce();
  startIdleSweeperOnce();

  const inflight = INFLIGHT.get(storeKey);
  if (inflight) return inflight;
  const pending = spawnSandboxPwClient(storeKey, routerUrl).finally(() => INFLIGHT.delete(storeKey));
  INFLIGHT.set(storeKey, pending);
  return pending;
}

async function spawnSandboxPwClient(
  storeKey: string,
  routerUrl: string,
): Promise<SandboxPwClientResult> {

  const session = getSandboxSession(storeKey);
  if (!session) {
    return { ok: false, error: "no sandbox session — call sandbox-repo-setup first" };
  }

  const cached = CACHE.get(storeKey);
  if (cached && cached.sessionId === session.id) {
    cached.lastUsedAt = Date.now();
    return { ok: true, client: cached.client, sessionId: session.id };
  }
  if (cached) {
    // Session changed — reconnect to the new sandbox pod.
    evict(storeKey);
  }

  // Discover the playwright-mcp port via the kata-sdk's /services route.
  let mcpPort: number;
  try {
    const resp = await session.request("/services", { method: "GET" });
    if (!resp.ok) {
      return { ok: false, error: `/services returned HTTP ${resp.status}` };
    }
    const services = (await resp.json()) as {
      playwrightMcp?: { up?: boolean; port?: number | null };
    };
    if (!services.playwrightMcp?.up || !services.playwrightMcp.port) {
      return { ok: false, error: "browser not yet ready in this sandbox; retry in ~10s" };
    }
    mcpPort = services.playwrightMcp.port;
  } catch (err) {
    return {
      ok: false,
      error: `failed to query /services: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // The router sends Host: 127.0.0.1:<port> upstream, which playwright-mcp's
  // host check accepts.
  const transport = new StreamableHTTPClientTransport(new URL("/mcp", routerUrl), {
    requestInit: {
      headers: {
        "X-Sandbox-ID": session.id,
        "X-Sandbox-Namespace": session.namespace,
        "X-Sandbox-Port": String(mcpPort),
      },
    },
  });

  const client = new Client(
    { name: "xyne-claw-sandbox-pw", version: "1.0.0" },
    { capabilities: {} },
  );
  try {
    await client.connect(transport as Parameters<typeof client.connect>[0]);
  } catch (err) {
    try { void transport.close(); } catch { /* ignore */ }
    return {
      ok: false,
      error: `failed to connect MCP: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  CACHE.set(storeKey, {
    client,
    transport,
    sessionId: session.id,
    lastUsedAt: Date.now(),
  });
  return { ok: true, client, sessionId: session.id };
}

/** Force-evict the cache for a storeKey (e.g. on stale-session error). */
export function evictSandboxPwClient(storeKey: string): void {
  evict(storeKey);
}
