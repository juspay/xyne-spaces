/**
 * Per-conversation clients of the Playwright MCP server that runs in the
 * conversation's own sandbox, next to the Chromium it drives.
 *
 * A call goes over streamable HTTP to <router>/mcp with the sandbox's signed
 * X-Sandbox-* headers; `/services` in the sandbox names the server's port.
 *
 * Cache keyed by storeKey (`<userId>_<conversationId>_<agentSlug>`) and session.id: a
 * conversation can have two sandboxes, and a replaced one's client closes once idle.
 *
 * Process exit: SIGTERM/SIGINT cleanup closes every cached client. We
 * deliberately do NOT register `uncaughtException`/`unhandledRejection`
 * handlers — the kata-sdk's earlier mistake of doing that destroyed every
 * live SandboxClaim on any unrelated rejection (e.g. a worktree git fetch),
 * causing minutes-long claim churn.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
// eslint-disable-next-line no-restricted-imports -- given configuredFetch below, so it opens no connection of its own
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import type { Session } from "@xyne/kata-sdk";
import { configuredFetch } from "../../mcp/safe-fetch.js";
import { getSandboxSession, readOnlyGuard } from "../sandbox/tools.js";

import { createLogger } from "../../logger.js";
const log = createLogger("client");

interface SandboxPwCacheEntry {
  client: Client;
  sessionId: string;
  lastUsedAt: number;
}

const CACHE = new Map<string, SandboxPwCacheEntry>();
const INFLIGHT = new Map<string, Promise<SandboxPwClientResult>>();

const cacheKey = (storeKey: string, sessionId: string) => `${storeKey}\u0000${sessionId}`;

const IDLE_TTL_MS = Number(process.env["SANDBOX_PW_IDLE_TTL_MS"]) > 0 ? Number(process.env["SANDBOX_PW_IDLE_TTL_MS"]) : 15 * 60_000;
const SWEEP_INTERVAL_MS = 60_000;

let sweeperStarted = false;
function startIdleSweeperOnce(): void {
  if (sweeperStarted) return;
  sweeperStarted = true;
  setInterval(() => {
    const cutoff = Date.now() - IDLE_TTL_MS;
    for (const [key, entry] of CACHE) {
      if (entry.lastUsedAt < cutoff) {
        log.info(`[sandbox-pw:${entry.sessionId.slice(0, 8)}] closing idle browser client`);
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
  CACHE.delete(key);
}

const READ_ONLY_ACTIONS = new Set([
  "browser_snapshot",
  "browser_take_screenshot",
  "browser_wait_for",
  "browser_console_messages",
  "browser_network_requests",
]);

export type SandboxPwClientResult =
  | { ok: true; client: Client; sessionId: string }
  | { ok: false; error: string };

/**
 * Connect to the sandbox's Playwright MCP server, or return the cached client.
 * Idempotent per conversation and sandbox: `run` picks which of the
 * conversation's sandboxes it uses.
 */
export async function getSandboxPwClient(
  storeKey: string,
  routerUrl: string,
  run: Parameters<typeof getSandboxSession>[1],
  action: string,
): Promise<SandboxPwClientResult> {
  installSignalHandlersOnce();
  startIdleSweeperOnce();

  const session = await getSandboxSession(storeKey, run);
  if (!session) {
    return { ok: false, error: "no sandbox session — call sandbox-repo-setup first" };
  }
  if (!READ_ONLY_ACTIONS.has(action)) {
    const denied = readOnlyGuard(session, { run: true });
    if (denied) return { ok: false, error: denied };
  }
  const key = cacheKey(storeKey, session.id);
  const inflight = INFLIGHT.get(key);
  if (inflight) return inflight;
  const pending = connectSandboxPwClient(key, session, routerUrl).finally(() => INFLIGHT.delete(key));
  INFLIGHT.set(key, pending);
  return pending;
}

async function connectSandboxPwClient(
  key: string,
  session: Session,
  routerUrl: string,
): Promise<SandboxPwClientResult> {
  const cached = CACHE.get(key);
  if (cached) {
    cached.lastUsedAt = Date.now();
    return { ok: true, client: cached.client, sessionId: session.id };
  }

  let port: number;
  try {
    const resp = await session.request("/services", { method: "GET" });
    const { playwrightMcp } = (await resp.json()) as {
      playwrightMcp?: { up?: boolean; port?: number | null };
    };
    if (!playwrightMcp) {
      return { ok: false, error: "this sandbox was made from an older image, without the browser tools' server. Destroy it and set it up again." };
    }
    if (!playwrightMcp.up || !playwrightMcp.port) {
      return { ok: false, error: "the browser is not ready in this sandbox yet; retry in ~10s" };
    }
    port = playwrightMcp.port;
  } catch (err) {
    return {
      ok: false,
      error: `failed to query /services: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const transport = new StreamableHTTPClientTransport(new URL("/mcp", routerUrl), {
    // Each request is signed on its own, and goes to the router and nowhere else.
    fetch: (url, init) => {
      const headers = new Headers(init?.headers);
      for (const [name, value] of Object.entries(session.sandboxHeaders(port))) headers.set(name, value);
      return configuredFetch(String(url), { ...init, headers }, { origins: [routerUrl], stream: true, maxRedirects: 0 });
    },
  });
  const client = new Client(
    { name: "xyne-claw-sandbox-pw", version: "1.0.0" },
    { capabilities: {} },
  );
  try {
    await client.connect(transport as Parameters<typeof client.connect>[0]);
  } catch (err) {
    void client.close().catch(() => {});
    return {
      ok: false,
      error: `failed to connect to the browser: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  CACHE.set(key, { client, sessionId: session.id, lastUsedAt: Date.now() });
  return { ok: true, client, sessionId: session.id };
}

/** Force-evict a conversation's client for one sandbox (e.g. on stale-session error). */
export function evictSandboxPwClient(storeKey: string, sessionId: string): void {
  evict(cacheKey(storeKey, sessionId));
}
