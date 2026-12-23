/**
 * Per-conversation cache of @playwright/mcp children that drive a
 * chromium-CDP running inside the user's sandbox.
 *
 * Architecture:
 *
 *   xyne-claw process
 *     │
 *     ├─ getOrSpawnSandboxPwClient(storeKey, ctx) — discovers session.id
 *     │   via getSandboxSession(storeKey, ctx), then via session.request('/services')
 *     │   learns the CDP port (9223 — TCP-forwarder bound on the sandbox pod's
 *     │   public IP, forwards loopback chromium :9222).
 *     │
 *     ├─ spawn `playwright-mcp --headless --isolated
 *     │       --cdp-endpoint http://<router>:8080
 *     │       --cdp-header "X-Sandbox-ID: <id>"
 *     │       --cdp-header "X-Sandbox-Namespace: <ns>"
 *     │       --cdp-header "X-Sandbox-Port: 9223"
 *     │       --cdp-header "X-Sandbox-Token: <signed for this sandbox and port>"`
 *     │   over StdioClientTransport. playwright-mcp in turn dials the
 *     │   sandbox-router-test (WS-capable fork) which forwards CDP/WS to
 *     │   chromium running inside the user's sandbox pod.
 *     │
 *     └─ MCP RPC over the spawned child's stdio.
 *
 * Cache keyed by storeKey (`<userId>_<conversationId>_<agentSlug>`) and session.id: a
 * conversation can have two sandboxes, and a replaced one's child closes once idle.
 *
 * Process exit: SIGTERM/SIGINT cleanup kills every cached child. We
 * deliberately do NOT register `uncaughtException`/`unhandledRejection`
 * handlers — the kata-sdk's earlier mistake of doing that destroyed every
 * live SandboxClaim on any unrelated rejection (e.g. a worktree git fetch),
 * causing minutes-long claim churn.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import type { Session } from "@xyne/kata-sdk";
import { getSandboxSession } from "../sandbox/tools.js";

import { createLogger } from "../../logger.js";
const log = createLogger("client");

interface SandboxPwCacheEntry {
  client: Client;
  transport: StdioClientTransport;
  sessionId: string;
  cdpPort: number;
  lastUsedAt: number;
  /** When the child's signed headers stop opening new connections. */
  headersExpireAt: number;
}

const CACHE = new Map<string, SandboxPwCacheEntry>();
const INFLIGHT = new Map<string, Promise<SandboxPwClientResult>>();

const cacheKey = (storeKey: string, sessionId: string) => `${storeKey}\u0000${sessionId}`;

const IDLE_TTL_MS = Number(process.env["SANDBOX_PW_IDLE_TTL_MS"]) > 0 ? Number(process.env["SANDBOX_PW_IDLE_TTL_MS"]) : 15 * 60_000;
const SWEEP_INTERVAL_MS = 60_000;
/** The child gets its headers once, at start, and may reconnect with them: they last a work day. */
const HEADERS_LIFETIME_SECONDS = 12 * 60 * 60;
/** A child is replaced this long before its headers expire. */
const HEADERS_MARGIN_MS = 5 * 60_000;

let sweeperStarted = false;
function startIdleSweeperOnce(): void {
  if (sweeperStarted) return;
  sweeperStarted = true;
  setInterval(() => {
    const cutoff = Date.now() - IDLE_TTL_MS;
    for (const [key, entry] of CACHE) {
      if (entry.lastUsedAt < cutoff) {
        log.info(`[sandbox-pw:${entry.sessionId.slice(0, 8)}] closing idle playwright-mcp`);
        evict(key);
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

function evict(key: string): void {
  const entry = CACHE.get(key);
  if (!entry) return;
  try { void entry.client.close(); } catch { /* ignore */ }
  try { void entry.transport.close(); } catch { /* ignore */ }
  CACHE.delete(key);
}

export type SandboxPwClientResult =
  | { ok: true; client: Client; sessionId: string }
  | { ok: false; error: string };

/**
 * Discover the CDP port via the sandbox's `/services` endpoint and spawn
 * (or return cached) an `@playwright/mcp` child wired to it through the
 * sandbox-router. Idempotent per conversation and sandbox: `run` picks which of
 * the conversation's sandboxes it uses.
 */
export async function getOrSpawnSandboxPwClient(
  storeKey: string,
  routerUrl: string,
  run: Parameters<typeof getSandboxSession>[1],
): Promise<SandboxPwClientResult> {
  installSignalHandlersOnce();
  startIdleSweeperOnce();

  const session = await getSandboxSession(storeKey, run);
  if (!session) {
    return { ok: false, error: "no sandbox session — call sandbox-repo-setup first" };
  }
  const key = cacheKey(storeKey, session.id);
  const inflight = INFLIGHT.get(key);
  if (inflight) return inflight;
  const pending = spawnSandboxPwClient(key, session, routerUrl).finally(() => INFLIGHT.delete(key));
  INFLIGHT.set(key, pending);
  return pending;
}

async function spawnSandboxPwClient(
  key: string,
  session: Session,
  routerUrl: string,
): Promise<SandboxPwClientResult> {
  const cached = CACHE.get(key);
  if (cached && Date.now() < cached.headersExpireAt - HEADERS_MARGIN_MS) {
    cached.lastUsedAt = Date.now();
    return { ok: true, client: cached.client, sessionId: session.id };
  }
  if (cached) {
    // The headers are about to expire: respawn.
    evict(key);
  }

  // Discover the CDP port via the kata-sdk's /services route.
  let cdpPort: number;
  try {
    const resp = await session.request("/services", { method: "GET" });
    if (!resp.ok) {
      return { ok: false, error: `/services returned HTTP ${resp.status}` };
    }
    const services = (await resp.json()) as {
      cdp?: { up?: boolean; port?: number | null };
    };
    if (!services.cdp?.up || !services.cdp.port) {
      return { ok: false, error: "chromium-CDP not yet ready in this sandbox; retry in ~10s" };
    }
    cdpPort = services.cdp.port;
  } catch (err) {
    return {
      ok: false,
      error: `failed to query /services: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // Spawn @playwright/mcp wired to the sandbox-router. The playwright-mcp
  // bin is pre-installed globally in the xyne-claw image (see Dockerfile).
  const headersExpireAt = Date.now() + HEADERS_LIFETIME_SECONDS * 1000;
  const args = [
    "--headless",
    "--isolated",
    "--cdp-endpoint", routerUrl,
    ...Object.entries(session.sandboxHeaders(cdpPort, HEADERS_LIFETIME_SECONDS)).flatMap(([name, value]) => ["--cdp-header", `${name}: ${value}`]),
  ];

  const transport = new StdioClientTransport({
    command: "playwright-mcp",
    args,
    // playwright-mcp creates a `.playwright-mcp` state dir in cwd; spawning
    // from /app/xyne-claw fails with EACCES. /tmp is always writable.
    cwd: "/tmp",
  });
  // Surface the child's stderr so MCP-side errors aren't silent.
  transport.stderr?.on("data", (chunk: Buffer) => {
    const line = chunk.toString("utf8").trimEnd();
    if (line) log.warn(`[sandbox-pw:${session.id.slice(0, 8)}] ${line}`);
  });

  const client = new Client(
    { name: "xyne-claw-sandbox-pw", version: "1.0.0" },
    { capabilities: {} },
  );
  try {
    await client.connect(transport);
  } catch (err) {
    try { void transport.close(); } catch { /* ignore */ }
    return {
      ok: false,
      error: `failed to connect MCP: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  CACHE.set(key, {
    client,
    transport,
    sessionId: session.id,
    cdpPort,
    lastUsedAt: Date.now(),
    headersExpireAt,
  });
  return { ok: true, client, sessionId: session.id };
}

/** Force-evict a conversation's client for one sandbox (e.g. on stale-session error). */
export function evictSandboxPwClient(storeKey: string, sessionId: string): void {
  evict(cacheKey(storeKey, sessionId));
}
