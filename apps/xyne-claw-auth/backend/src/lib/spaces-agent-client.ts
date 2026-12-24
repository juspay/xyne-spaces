/**
 * How claw-auth acts in Spaces as a Claw agent. A Claw agent is a Spaces app (Agent.spacesAppId)
 * whose bot user is `userType AGENT`, installed per workspace. It acts only as itself, never on
 * behalf of a user.
 *
 * 1. Service assertion (x-service-assertion): proves "this call is from claw-auth". ES256, signed
 *    with CLAW_SERVICE_PRIVATE_KEY (Spaces holds only the public key), single use, at most 60 s,
 *    bound to one method + path.
 * 2. App token: a 10-minute ES256 token from Spaces for one agent install, named by workspace and
 *    bot (POST /api/claw-agents/service/app-token). Nothing long-lived is stored; Spaces refuses
 *    the app's old long-lived JWT for an agent. Asked for as `publicFor` a person, the token
 *    reads only what is public to them (Spaces claw/publicOnly.ts): their run without their access.
 *
 * claw-auth keeps its own list of installs (agent_spaces_installs, written when an agent is added),
 * so every Spaces call names the workspace and bot: Spaces reads as that bot, never across
 * workspaces. The call carries a bot note Spaces signed for that workspace (lib/bot-notes.ts).
 * Tokens are cached in memory until a minute before expiry.
 */

import { internalFetch } from "./safe-fetch.js";
import { CONFIG } from "../config.js";
import { agentOfSpacesApp, agentPrincipal } from "../acl/identity.js";
import { runAs } from "../acl/principal.js";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { CLAW_SESSION_HEADER } from "./spaces-session.js";
import { hasBotNote, keepBotNote, withBotNote } from "./bot-notes.js";
import { SERVICE_ASSERTION_HEADER, ServiceAuthNotConfiguredError, serviceSigningConfigured, signServiceAssertion } from "./service-assertion.js";

const log = createLogger("spaces-agent-client");

const tokenCache = new Map<string, SpacesAgentAuth>();

const TOKEN_REFRESH_MARGIN_MS = 60_000;
const SERVICE_TIMEOUT_MS = 10_000;

/** A Claw agent's app installed in one Spaces workspace. */
export interface SpacesAgentInstall {
  appId: string;
  workspaceId: string;
  botUserId: string;
}

export interface SpacesAgentAuth {
  /** Bearer token for Spaces' app API (/api/apps/*) and the /claw routes, as the agent's bot. */
  agentToken: string;
  workspaceId: string;
  appId: string;
  botUserId: string;
  expiresAt: number;
}

/** Which token of an install: its full one, or the one for what is public to a person (their Spaces user id). */
export interface AgentTokenOptions {
  publicFor?: string | undefined;
}

const tokenCacheKey = (install: SpacesAgentInstall, publicFor?: string) => `${install.appId}|${install.workspaceId}|${publicFor ?? ""}`;

/** Drops every token of an install. */
function forgetTokens(install: SpacesAgentInstall): void {
  for (const key of tokenCache.keys()) if (key.startsWith(tokenCacheKey(install))) tokenCache.delete(key);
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
export async function serviceCall<T>(method: "GET" | "POST", path: string, body?: unknown, timeoutMs = SERVICE_TIMEOUT_MS, extraHeaders: Record<string, string> = {}): Promise<T> {
  const url = `${CONFIG.spacesInternalUrl.replace(/\/+$/, "")}${path}`;
  const res = await internalFetch(url, {
    method,
    headers: {
      ...extraHeaders,
      [SERVICE_ASSERTION_HEADER]: mintServiceAssertion(method, path),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) throw new SpacesAgentError(json.error ?? `Spaces ${method} ${path} failed (${res.status})`, res.status);
  return json;
}

// ── Claw user binding ────────────────────────────────────────────────────────

const BINDING_PATH = "/api/claw-agents/claw-user-binding";

/**
 * Bind Claw user `clawUserId` to the person `clawSession` names (their Claw session token),
 * so Spaces' first-passkey vouch names it (Spaces claw/passkeyVouch.ts). Idempotent. Throws
 * SpacesAgentError: 403 "sign-in-again" (no fresh sign-in), 409 "bound-to-another-person".
 */
export async function bindClawUserInSpaces(clawSession: string, clawUserId: string): Promise<void> {
  await serviceCall("POST", BINDING_PATH, { clawUserId }, SERVICE_TIMEOUT_MS, { [CLAW_SESSION_HEADER]: clawSession });
}

// ── Bot notes ────────────────────────────────────────────────────────────────

/** Spaces doesn't take the bot note (its claw-agents.controller.ts installClaim). */
const noteRefused = (err: unknown): boolean => err instanceof SpacesAgentError && err.status === 403;

/** A service call for an agent's install, with its workspace's bot note. */
const installCall = <T>(install: SpacesAgentInstall, method: "GET" | "POST", path: string, body?: unknown): Promise<T> =>
  (noteOnItsWay.get(install.workspaceId) ?? Promise.resolve()).then(() => withBotNote(install.workspaceId, noteRefused, (note) => serviceCall<T>(method, path, body, SERVICE_TIMEOUT_MS, note)));

const PERSON_NOTE_PATH = "/api/claw-agents/bot-note";
const PERSON_CALL_TIMEOUT_MS = 3_000;
/** How long a workspace isn't looked at again for a note: once it has one, and after a failure. */
const NOTE_RECHECK_MS = 10 * 60_000;
const NOTE_RETRY_MS = 30_000;
const noteNextCheck = new Map<string, number>();
/** Per workspace, the check for a person's note now running: a bot token asked for meanwhile waits for it. */
const noteOnItsWay = new Map<string, Promise<void>>();

/** Asks Spaces for a bot note from the person `clawSession` names, for that session's workspace, and keeps it. Never throws. */
async function askPersonBotNote(clawSession: string): Promise<boolean> {
  try {
    const { note } = await serviceCall<{ note: string }>("POST", PERSON_NOTE_PATH, undefined, PERSON_CALL_TIMEOUT_MS, { [CLAW_SESSION_HEADER]: clawSession });
    return await keepBotNote(note);
  } catch (err) {
    log.warn(`[spaces-agent-client] no bot note from the person's session: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/** Keep a bot note from a signed-in person when their workspace has none, or one that ends soon. Never throws; callers don't wait for it. */
export async function keepPersonBotNote(clawSession: string, workspaceId: string): Promise<void> {
  if (Date.now() < (noteNextCheck.get(workspaceId) ?? 0)) return;
  if (noteNextCheck.size > 5000) noteNextCheck.clear();
  noteNextCheck.set(workspaceId, Date.now() + NOTE_RETRY_MS);
  const check = (async () => {
    const has = await hasBotNote(workspaceId).catch(() => null);
    if (has === null) return;
    if (has || (await askPersonBotNote(clawSession))) noteNextCheck.set(workspaceId, Date.now() + NOTE_RECHECK_MS);
  })().finally(() => noteOnItsWay.delete(workspaceId));
  noteOnItsWay.set(workspaceId, check);
  await check;
}

// ── The chat page's person ───────────────────────────────────────────────────

/**
 * The Claw user token of the person `clawSession` names (their Claw session token), for a run they
 * start on Claw's own chat page. Undefined when Spaces doesn't give one: the run then reads only what
 * is public. Never throws.
 */
export async function personClawUserToken(clawSession: string): Promise<string | undefined> {
  try {
    return (await serviceCall<{ token: string }>("POST", "/api/claw-agents/user-token", undefined, PERSON_CALL_TIMEOUT_MS, { [CLAW_SESSION_HEADER]: clawSession })).token;
  } catch (err) {
    log.warn(`[spaces-agent-client] no Claw user token from the person's session: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

// ── Agent apps ───────────────────────────────────────────────────────────────

/** The agent's Spaces app id (set when it is added to a workspace), or null. */
export async function agentAppId(clawAgentId: string): Promise<string | null> {
  const row = await prisma.agent.findUnique({ where: { id: clawAgentId }, select: { spacesAppId: true } });
  return row?.spacesAppId ?? null;
}

/** The workspaces the agent is added to. */
export async function findAgentInstalls(clawAgentId: string): Promise<SpacesAgentInstall[]> {
  return prisma.agentSpacesInstall.findMany({
    where: { agentId: clawAgentId },
    select: { appId: true, workspaceId: true, botUserId: true },
  });
}

/** The agent's install in `workspaceId`, or null when it isn't added there. */
export async function findAgentInstall(clawAgentId: string, workspaceId: string): Promise<SpacesAgentInstall | null> {
  return prisma.agentSpacesInstall.findUnique({
    where: { agentId_workspaceId: { agentId: clawAgentId, workspaceId } },
    select: { appId: true, workspaceId: true, botUserId: true },
  });
}

/** Remember that the agent is added to `install.workspaceId` (register-in-spaces). */
export async function recordAgentInstall(clawAgentId: string, install: SpacesAgentInstall): Promise<void> {
  await prisma.agentSpacesInstall.upsert({
    where: { agentId_workspaceId: { agentId: clawAgentId, workspaceId: install.workspaceId } },
    create: { agentId: clawAgentId, ...install },
    update: { appId: install.appId, botUserId: install.botUserId },
  });
  forgetTokens(install);
}

/** Spaces says the install is gone (removed or disabled there): stop acting in that workspace. Done as the agent, whoever asked for the token. */
async function forgetAgentInstall(install: SpacesAgentInstall): Promise<void> {
  const agent = await agentOfSpacesApp(install.appId);
  if (agent) {
    await runAs(agentPrincipal(agent.orgId, agent.slug), () =>
      prisma.agentSpacesInstall.deleteMany({ where: { appId: install.appId, workspaceId: install.workspaceId } }));
  }
  forgetTokens(install);
}

// ── App tokens ───────────────────────────────────────────────────────────────

/** A 10-minute app token for the agent's install (cached until a minute before expiry). A 404 forgets the install. */
export async function getAgentAuth(install: SpacesAgentInstall, { publicFor }: AgentTokenOptions = {}): Promise<SpacesAgentAuth> {
  const cacheKey = tokenCacheKey(install, publicFor);
  const hit = tokenCache.get(cacheKey);
  if (hit && hit.expiresAt - TOKEN_REFRESH_MARGIN_MS > Date.now()) return hit;
  let r: { token: string; expiresAt: number; botUserId: string; read?: string };
  try {
    r = await installCall(install, "POST", "/api/claw-agents/service/app-token", {
      appId: install.appId,
      workspaceId: install.workspaceId,
      botUserId: install.botUserId,
      ...(publicFor ? { read: "public", forUser: publicFor } : {}),
    });
  } catch (err) {
    if (err instanceof SpacesAgentError && err.status === 404) await forgetAgentInstall(install);
    throw err;
  }
  // A Spaces version that doesn't know public-only tokens answers with the full one: never use that here.
  if (publicFor && r.read !== "public") throw new SpacesAgentError("Spaces did not give a public-only token", 501);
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
export async function getSpacesAuthForAgent(args: { clawAgentId: string; workspaceId: string } & AgentTokenOptions): Promise<SpacesAgentAuth | null> {
  if (!args.clawAgentId || !args.workspaceId) return null;
  try {
    const install = await findAgentInstall(args.clawAgentId, args.workspaceId);
    return install ? await getAgentAuth(install, args) : null;
  } catch (err) {
    log.warn(`[spaces-agent-client] agent auth failed agent=${args.clawAgentId}:`, err instanceof Error ? err.message : err);
    return null;
  }
}

/** Which agent install a directory read is for: the agent and the workspace it acts in. */
export interface DirectoryAuth {
  clawAgentId: string;
  workspaceId: string;
}

/**
 * A directory GET on Spaces (/api/claw-agents/service/users, /service/groups; claw/directory.ts)
 * with claw-auth's service assertion, naming the agent install it acts for. Spaces reads as that
 * bot, so it answers only about that workspace. Null when the agent isn't added there, on 404, or
 * on any error (logged).
 */
export async function agentDirectoryGet<T>(auth: DirectoryAuth, path: string, query: Record<string, string> = {}): Promise<T | null> {
  const what = path;
  try {
    const install = await findAgentInstall(auth.clawAgentId, auth.workspaceId);
    if (!install) return null;
    const params = new URLSearchParams({ ...query, appId: install.appId, workspaceId: install.workspaceId, botUserId: install.botUserId });
    return await installCall<T>(install, "GET", `/api/claw-agents/service${path}?${params.toString()}`);
  } catch (err) {
    if (!(err instanceof SpacesAgentError && err.status === 404)) {
      log.warn(`[spaces-agent-client] directory ${what} failed agent=${auth.clawAgentId}:`, err instanceof Error ? err.message : err);
    }
    return null;
  }
}
