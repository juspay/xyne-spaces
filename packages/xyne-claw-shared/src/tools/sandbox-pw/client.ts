/**
 * Per-conversation cache of @playwright/mcp children that drive a
 * chromium-CDP running inside the user's sandbox.
 *
 * Architecture:
 *
 *   xyne-claw process
 *     │
 *     ├─ getOrSpawnSandboxPwClient(storeKey, ctx) — discovers session.id
 *     │   via getSandboxSession(storeKey), then via session.request('/services')
 *     │   learns the CDP port (9223 — TCP-forwarder bound on the sandbox pod's
 *     │   public IP, forwards loopback chromium :9222).
 *     │
 *     ├─ spawn `playwright-mcp --headless --isolated
 *     │       --cdp-endpoint http://<router>:8080
 *     │       --cdp-header "X-Sandbox-ID: <id>"
 *     │       --cdp-header "X-Sandbox-Namespace: <ns>"
 *     │       --cdp-header "X-Sandbox-Port: 9223"`
 *     │   over StdioClientTransport. playwright-mcp in turn dials the
 *     │   sandbox-router-test (WS-capable fork) which forwards CDP/WS to
 *     │   chromium running inside the user's sandbox pod.
 *     │
 *     └─ MCP RPC over the spawned child's stdio.
 *
 * Cache keyed by storeKey (`<userId>_<conversationId>_<agentSlug>`). On stale-session
 * detection (cached.sessionId !== current session.id), we evict + respawn.
 *
 * Process exit: the host closes cached children after admitted tool calls drain. We
 * deliberately do NOT register `uncaughtException`/`unhandledRejection`
 * handlers — the kata-sdk's earlier mistake of doing that destroyed every
 * live SandboxClaim on any unrelated rejection (e.g. a worktree git fetch),
 * causing minutes-long claim churn.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { getSandboxSession } from "../sandbox/tools.js";

import { createLogger } from "../../logger.js";
const log = createLogger("client");

interface SandboxPwCacheEntry {
  client: Client;
  transport: StdioClientTransport;
  sessionId: string;
  cdpPort: number;
  lastUsedAt: number;
}

const CACHE = new Map<string, SandboxPwCacheEntry>();
const CLOSING = new Set<Promise<void>>();
const INFLIGHT = new Map<string, Promise<SandboxPwClientResult>>();

const IDLE_TTL_MS = Number(process.env["SANDBOX_PW_IDLE_TTL_MS"]) > 0 ? Number(process.env["SANDBOX_PW_IDLE_TTL_MS"]) : 15 * 60_000;
const SWEEP_INTERVAL_MS = 60_000;

let sweeperStarted = false;
let sweeper: ReturnType<typeof setInterval> | undefined;
let draining = false;
function startIdleSweeperOnce(): void {
  if (draining || sweeperStarted) return;
  sweeperStarted = true;
  sweeper = setInterval(() => {
    const cutoff = Date.now() - IDLE_TTL_MS;
    for (const [storeKey, entry] of CACHE) {
      if (entry.lastUsedAt < cutoff) {
        log.info(`[sandbox-pw:${entry.sessionId.slice(0, 8)}] closing idle playwright-mcp for ${storeKey}`);
        evict(storeKey);
      }
    }
  }, SWEEP_INTERVAL_MS).unref();
}

export function beginSandboxPwDrain(): void {
  draining = true;
  if (sweeper) clearInterval(sweeper);
  sweeper = undefined;
}

export async function closeSandboxPwClients(): Promise<void> {
  await Promise.allSettled([...INFLIGHT.values()]);
  const entries = [...CACHE.values()];
  CACHE.clear();
  await Promise.all([...CLOSING, ...entries.map(closeEntry)]);
}

async function closeEntry(entry: SandboxPwCacheEntry): Promise<void> {
  const results = await Promise.allSettled([entry.client.close(), entry.transport.close()]);
  const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed.length) throw new Error(`Playwright cleanup failed: ${failed.map(r => String(r.reason)).join('; ')}`);
}

function evict(storeKey: string): void {
  const entry = CACHE.get(storeKey);
  if (!entry) return;
  CACHE.delete(storeKey);
  const task = closeEntry(entry);
  CLOSING.add(task);
  void task.finally(() => CLOSING.delete(task)).catch(error => log.warn(`[sandbox-pw] cleanup failed: ${String(error)}`));
}

export type SandboxPwClientResult =
  | { ok: true; client: Client; sessionId: string }
  | { ok: false; error: string };

/**
 * Discover the CDP port via the sandbox's `/services` endpoint and spawn
 * (or return cached) an `@playwright/mcp` child wired to it through the
 * sandbox-router. Idempotent per storeKey; respawns if the underlying
 * sandbox session has changed.
 */
export async function getOrSpawnSandboxPwClient(
  storeKey: string,
  routerUrl: string,
): Promise<SandboxPwClientResult> {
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
    // Session changed — respawn against the new sandbox pod.
    evict(storeKey);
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
  const args = [
    "--headless",
    "--isolated",
    "--cdp-endpoint", routerUrl,
    "--cdp-header", `X-Sandbox-ID: ${session.id}`,
    "--cdp-header", `X-Sandbox-Namespace: ${session.namespace}`,
    "--cdp-header", `X-Sandbox-Port: ${cdpPort}`,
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

  CACHE.set(storeKey, {
    client,
    transport,
    sessionId: session.id,
    cdpPort,
    lastUsedAt: Date.now(),
  });
  return { ok: true, client, sessionId: session.id };
}

/** Force-evict the cache for a storeKey (e.g. on stale-session error). */
export function evictSandboxPwClient(storeKey: string): void {
  evict(storeKey);
}
