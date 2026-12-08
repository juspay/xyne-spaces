/**
 * How claw-auth acts in Spaces as a Claw agent. A Claw agent is a Spaces app (Agent.spacesAppId)
 * whose bot user is `userType AGENT`, installed per workspace. It acts only as itself, never on
 * behalf of a user.
 *
 * 1. Service assertion (x-service-assertion): proves "this call is from claw-auth". ES256, signed
 *    with CLAW_SERVICE_PRIVATE_KEY (Spaces holds only the public key), single use, at most 60 s,
 *    bound to one method + path.
 * 2. App token: a 10-minute ES256 token from Spaces for the agent's app in one workspace
 *    (POST /api/claw-agents/service/app-token). Nothing long-lived is stored; Spaces refuses the
 *    app's old long-lived JWT for an agent.
 *
 * Tokens and install lookups are cached in memory (tokens until a minute before expiry).
 */

import { internalFetch } from "./safe-fetch.js";
import { CONFIG } from "../config.js";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { SERVICE_ASSERTION_HEADER, ServiceAuthNotConfiguredError, serviceSigningConfigured, signServiceAssertion } from "./service-assertion.js";

const log = createLogger("spaces-agent-client");

const INSTALL_CACHE_MS = 5 * 60_000;
const INSTALL_MISS_CACHE_MS = 30_000;
const TOKEN_REFRESH_MARGIN_MS = 60_000;
const SERVICE_TIMEOUT_MS = 10_000;

/** A Claw agent's app installed in one Spaces workspace. */
export interface SpacesAgentInstall {
  appId: string;
  workspaceId: string;
  botUserId: string;
  installedAppId: string;
}

export interface SpacesAgentAuth {
  /** Bearer token for Spaces' app API (/api/apps/*) and the /claw routes, as the agent's bot. */
  agentToken: string;
  workspaceId: string;
  appId: string;
  botUserId: string;
  expiresAt: number;
}

export class SpacesAgentError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

// ── Service assertion (lib/service-assertion.ts) ─────────────────────────────

export function agentCallsConfigured(): boolean {
  return serviceSigningConfigured();
}

/** One-shot assertion from claw-auth to Spaces for `method path`. */
export function mintServiceAssertion(method: string, path: string): string {
  try {
    return signServiceAssertion("xyne-spaces", method, path);
  } catch (err) {
    if (err instanceof ServiceAuthNotConfiguredError) throw new SpacesAgentError(err.message, 503);
    throw err;
  }
}

/** A signed claw-auth → Spaces service call (throws SpacesAgentError on non-2xx). */
export async function serviceCall<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const url = `${CONFIG.spacesInternalUrl.replace(/\/+$/, "")}${path}`;
  const res = await internalFetch(url, {
    method,
    headers: {
      [SERVICE_ASSERTION_HEADER]: mintServiceAssertion(method, path),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    redirect: "manual",
    signal: AbortSignal.timeout(SERVICE_TIMEOUT_MS),
  });
  const json = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) throw new SpacesAgentError(json.error ?? `Spaces ${method} ${path} failed (${res.status})`, res.status);
  return json;
}

// ── Claw user binding ────────────────────────────────────────────────────────

const BINDING_PATH = "/api/claw-agents/claw-user-binding";

/**
 * Bind Claw user `clawUserId` to the person signed in with `cookie` (their own Spaces session),
 * so Spaces' first-passkey vouch names it (Spaces claw/passkeyVouch.ts). Idempotent. Throws
 * SpacesAgentError: 403 "sign-in-again" (no fresh sign-in), 409 "bound-to-another-person".
 */
export async function bindClawUserInSpaces(cookie: string, workspaceId: string | undefined, clawUserId: string): Promise<void> {
  const res = await internalFetch(`${CONFIG.spacesInternalUrl.replace(/\/+$/, "")}${BINDING_PATH}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Cookie: cookie,
      ...(workspaceId ? { "x-workspace-id": workspaceId } : {}),
      [SERVICE_ASSERTION_HEADER]: mintServiceAssertion("POST", BINDING_PATH),
    },
    body: JSON.stringify({ clawUserId }),
    redirect: "manual",
    signal: AbortSignal.timeout(SERVICE_TIMEOUT_MS),
  });
  if (res.ok) return;
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  throw new SpacesAgentError(json.error ?? `Spaces claw-user-binding failed (${res.status})`, res.status);
}

// ── Agent apps ───────────────────────────────────────────────────────────────

const installCache = new Map<string, { at: number; value: SpacesAgentInstall[] }>();

/** The agent's Spaces app id (set when it is added to a workspace), or null. */
export async function agentAppId(clawAgentId: string): Promise<string | null> {
  const row = await prisma.agent.findUnique({ where: { id: clawAgentId }, select: { spacesAppId: true } });
  return row?.spacesAppId ?? null;
}

/** The workspaces the agent's app is active in. */
export async function findAgentInstalls(clawAgentId: string): Promise<SpacesAgentInstall[]> {
  const hit = installCache.get(clawAgentId);
  if (hit && Date.now() - hit.at < (hit.value.length ? INSTALL_CACHE_MS : INSTALL_MISS_CACHE_MS)) return hit.value;
  const appId = await agentAppId(clawAgentId);
  const installs = appId
    ? ((await serviceCall<{ installs: SpacesAgentInstall[] }>("GET", `/api/claw-agents/service/apps/${encodeURIComponent(appId)}/installs`)).installs ?? [])
    : [];
  installCache.set(clawAgentId, { at: Date.now(), value: installs });
  if (installCache.size > 5000) installCache.clear();
  return installs;
}

/** The agent's install in `workspaceId`, or null when it isn't added there. */
export async function findAgentInstall(clawAgentId: string, workspaceId: string): Promise<SpacesAgentInstall | null> {
  return (await findAgentInstalls(clawAgentId)).find((i) => i.workspaceId === workspaceId) ?? null;
}

/** Forget cached installs for one agent (after it is added to or removed from a workspace). */
export function forgetInstallsForAgent(clawAgentId: string): void {
  installCache.delete(clawAgentId);
}

// ── App tokens ───────────────────────────────────────────────────────────────

const tokenCache = new Map<string, SpacesAgentAuth>();

/** A 10-minute app token for the agent's install (cached until a minute before expiry). */
export async function getAgentAuth(install: SpacesAgentInstall): Promise<SpacesAgentAuth> {
  const cacheKey = `${install.appId}|${install.workspaceId}`;
  const hit = tokenCache.get(cacheKey);
  if (hit && hit.expiresAt - TOKEN_REFRESH_MARGIN_MS > Date.now()) return hit;
  const r = await serviceCall<{ token: string; expiresAt: number; botUserId: string }>("POST", "/api/claw-agents/service/app-token", {
    appId: install.appId,
    workspaceId: install.workspaceId,
  });
  const auth: SpacesAgentAuth = {
    agentToken: r.token,
    workspaceId: install.workspaceId,
    appId: install.appId,
    botUserId: r.botUserId,
    expiresAt: r.expiresAt * 1000,
  };
  tokenCache.set(cacheKey, auth);
  if (tokenCache.size > 5000) tokenCache.clear();
  return auth;
}

/**
 * Spaces auth for `clawAgentId` in `workspaceId`: the agent's own app token (it never acts for a
 * user). Null when the agent isn't added to that workspace or Spaces refuses.
 */
export async function getSpacesAuthForAgent(args: { clawAgentId: string; workspaceId: string }): Promise<SpacesAgentAuth | null> {
  if (!args.clawAgentId || !args.workspaceId) return null;
  try {
    const install = await findAgentInstall(args.clawAgentId, args.workspaceId);
    return install ? await getAgentAuth(install) : null;
  } catch (err) {
    log.warn(`[spaces-agent-client] agent auth failed agent=${args.clawAgentId}:`, err instanceof Error ? err.message : err);
    return null;
  }
}
