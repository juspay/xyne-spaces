import { requestPath } from "../lib/request-path.js";
import type { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { CONFIG } from "../config.js";
import { internalFetch } from "../lib/safe-fetch.js";
import { resolveWorkspaceOrg } from "../lib/spaces-mapping.js";
import { HttpError } from "../lib/http.js";
import { ensureUserExists, resolveClawUserIdForSpacesIdentity } from "../lib/users-jit.js";
import { authenticateCaller, serviceAuthHeaders } from "../lib/service-assertion.js";
import { CLAW_SESSION_HEADER, CLAW_SESSION_PATH, clawSessionToken } from "../lib/spaces-session.js";
import { checkResultCallbackToken, verifySessionToken, type SessionTokenPayload } from "../lib/session-tokens.js";
import { DELEGATION_HEADER, verifySpacesDelegation } from "../lib/spaces-delegation.js";
import { claimDelegationJti } from "../lib/spaces-event-replay.js";
import { keepPersonBotNote } from "../lib/spaces-agent-client.js";
import { prisma } from "../db.js";
import { enterAs, isPerson, isPersonInOrg, principalOf, type PersonPrincipal, type Principal } from "../acl/principal.js";
import { activeOrgOfUser, runOrg, runPrincipal, servicePrincipal, userPrincipal, userPrincipalIn } from "../acl/identity.js";
import { AGENT_RUN_USER } from "../lib/agent-owned-run.js";
import { runEnded } from "../lib/run-ended.js";

import { createLogger } from "../logger.js";
const log = createLogger("require-auth");

/** How the request's user was authenticated. */
export type VerifiedVia = "session" | "delegation" | "run-token";
export interface VerifiedUser {
  userId: string;
  orgId?: string;
  via: VerifiedVia;
}
// The user each request was authenticated as. Written only here, by the branch that verified
// them; unlike the x-user-id header, nothing outside this module can set it.
const verifiedUsers = new WeakMap<Request, VerifiedUser>();

/** The user this request was authenticated as, and how; undefined when it names none. */
export function verifiedUser(req: Request): VerifiedUser | undefined {
  return verifiedUsers.get(req);
}

function rememberUser(req: Request, userId: string, orgId: string | undefined, via: VerifiedVia): void {
  verifiedUsers.set(req, { userId, ...(orgId ? { orgId } : {}), via });
}

// The people this request's gates already built principals for: a stacked gate (mount level and
// per route, or a session gate then a run gate) for the same person reuses their ids.
const builtPrincipals = new WeakMap<Request, PersonPrincipal[]>();

function remembered(req: Request, userId: string): PersonPrincipal | undefined {
  return builtPrincipals.get(req)?.find((p) => p.userId === userId);
}

function remember(req: Request, p: Principal): Principal {
  if (isPerson(p)) builtPrincipals.set(req, [...(builtPrincipals.get(req) ?? []), p]);
  return p;
}

async function userPrincipalFor(req: Request, userId: string, orgId: string | undefined, extraIds: readonly (string | undefined)[]): Promise<Principal> {
  const known = remembered(req, userId);
  if (!known) return remember(req, await (orgId ? userPrincipalIn(userId, orgId, extraIds) : userPrincipal(userId, undefined, extraIds)));
  const ids = [...new Set([...known.ids, ...extraIds.filter((v): v is string => !!v)])];
  return { kind: "user", userId, ids, orgId: orgId ?? known.orgId };
}

/**
 * The run's principal, as acl/identity.ts runPrincipal builds it, without repeating the lookups
 * this request already made: the org attachOrgContext read for the run's user (`orgId`), and the
 * ids of a principal a stacked gate built for them. An agent-owned run takes the agent's org. A field
 * added to a run's principal there is needed here too.
 */
async function runPrincipalFor(req: Request, run: SessionTokenPayload, orgId?: string): Promise<Principal> {
  if (run.uid === AGENT_RUN_USER) return runPrincipal(run);
  const person = remembered(req, run.uid) ?? (orgId ? await userPrincipalIn(run.uid, orgId) : undefined);
  if (!person) return remember(req, await runPrincipal(run));
  const org = runOrg(run, orgId ?? person.orgId);
  return remember(req, { kind: "run", userId: run.uid, ids: person.ids, orgId: org, sessionId: run.sid, agentSlug: run.aslug, ...(run.ws ? { workspaceId: run.ws } : {}) });
}

/**
 * Continue as the principal `build` makes. Building it reads the database; a failure there is
 * answered 503 (Express 4 drops an async middleware's rejection, which would leave the caller
 * waiting), never treated as "no one".
 */
async function enterBuilt(req: Request, res: Response, next: NextFunction, build: () => Promise<Principal>): Promise<void> {
  let principal: Principal;
  try {
    principal = await build();
  } catch (err) {
    log.warn(`[require-auth] building the principal failed ${req.method} ${requestPath(req)}:`, err instanceof Error ? err.message : err);
    res.setHeader("Retry-After", "1");
    res.status(503).json({ success: false, error: "Authentication service unavailable", code: "AUTH_UPSTREAM_UNAVAILABLE" });
    return;
  }
  enterAs(req, principal, next);
}

/** Continue the request as the person this gate verified (acl/principal.ts). Stacked gates reuse it. */
async function continueAsVerifiedUser(req: Request, res: Response, next: NextFunction): Promise<void> {
  await enterBuilt(req, res, next, async () => {
    const user = verifiedUsers.get(req);
    if (!user) throw new Error("require-auth: no verified user to continue as");
    const known = principalOf(req);
    return known?.kind === "user" && known.userId === user.userId
      ? known
      : userPrincipalFor(req, user.userId, user.orgId, [headerValue(req, "x-spaces-user-id")]);
  });
}

/**
 * Attach phase-1 org context to the request as headers, right after `x-user-id`
 * is set. Read-only: looks up the user's org, while it is ACTIVE, and their `OrgMember.role` and
 * stamps `x-org-id` / `x-user-role` for downstream handlers (getTenantContext).
 *
 * Non-breaking and best-effort: if the user has no org yet (should not happen
 * post-backfill — JIT attaches new users to the default org, see users-jit.ts)
 * or the lookup fails, we simply leave the headers unset. Nothing downstream
 * requires them this phase.
 *
 * Called only after the caller's identity is authenticated: from the Spaces
 * session, a Spaces delegation token or a run token.
 */
async function attachOrgContext(req: Request, userId: string): Promise<string | undefined> {
  try {
    const orgId = await activeOrgOfUser(userId);
    if (!orgId) return undefined;

    req.headers["x-org-id"] = orgId;

    const member = await prisma.orgMember.findUnique({
      where: { userId_orgId: { userId, orgId } },
      select: { role: true },
    });
    if (member?.role) req.headers["x-user-role"] = member.role;
    return orgId;
  } catch (err) {
    log.warn(`[require-auth] attachOrgContext(${userId}) failed:`, err instanceof Error ? err.message : err);
    return undefined;
  }
}

/** A trimmed, non-empty string. */
const Text = z.string().trim().min(1);
/** Spaces' /api/auth/me answer for a signed-in user; a blank optional field reads as absent. */
const SpacesMe = z.object({
  user: z.object({
    id: Text,
    workspaceId: Text.optional().catch(undefined),
    memberId: Text.optional().catch(undefined),
  }),
});

interface VerifiedSpacesIdentity {
  userId: string;
  workspaceId?: string;
  orgMemberId?: string;
}

/**
 * Strip inbound org-context and Spaces-identity headers so a client can NEVER
 * inject them. `x-org-id` / `x-user-role` are derived SERVER-SIDE (by
 * `attachOrgContext` on a verified session); the `x-spaces-*` headers are stamped
 * only by VERIFIED branches below (session /me success, a delegation token or a run
 * token, via stampVerifiedIdentity). A client supplying any of them is attempting
 * to spoof identity/org context.
 *
 * Removing them at entry makes identity and org context fail-CLOSED: e.g. a
 * service-assertion request carrying a forged `x-spaces-user-id` can no longer
 * impersonate that user through matchesAuthenticatedUserId / getRequesterAliases,
 * and a failed/absent org attach yields an EMPTY org (→ getOrgId undefined → safe
 * no-match) rather than an attacker-chosen org. x-user-id is removed too: every
 * branch that authenticates a user sets it from the verified source.
 */
function stripClientOrgHeaders(req: Request): void {
  verifiedUsers.delete(req);
  delete req.headers["x-user-id"];
  delete req.headers["x-org-id"];
  delete req.headers["x-user-role"];
  delete req.headers["x-spaces-user-id"];
  delete req.headers["x-spaces-workspace-id"];
  delete req.headers["x-spaces-org-member-id"];
}

// Memoize the Spaces /api/auth/me lookup per request. Routes now stack
// mount-level auth (main.ts) with per-route auth (defense-in-depth), and
// without this each layer would re-fetch /me for the same request.
const SPACES_IDENTITY = Symbol("spacesIdentity");

/** Identity lookups are on the hot path of every signed-in request, so the
 *  budget stays short. Env-tunable because the right value depends on how
 *  loaded the Spaces pods are, and raising it should not need a code change. */
const SPACES_ME_TIMEOUT_MS = Math.max(
  500,
  Number(process.env["SPACES_ME_TIMEOUT_MS"]) || 5000,
);

/** `fetch`'s Response, aliased so it isn't shadowed by Express's `Response`. */
type Response_ = Awaited<ReturnType<typeof fetch>>;

/**
 * The outcome of asking Spaces who the caller is.
 *
 * The three cases MUST stay distinct. Collapsing "we could not reach Spaces"
 * into "this caller is not authenticated" is what logs real users out: the
 * browser sees a 401 from its own origin and the dashboard's axios interceptor
 * (apps/dashboard/src/services/clients/apiClient.ts) responds by clearing auth
 * tokens and redirecting to /auth. A `/claw/*` request that merely timed out
 * would end a healthy session.
 */
type SpacesIdentity =
  | ({ kind: "user" } & VerifiedSpacesIdentity)
  /** Spaces answered, and the answer was "nobody" — a real auth failure. */
  | { kind: "anonymous" }
  /** Spaces could not be asked (timeout / network / 5xx). Says NOTHING about
   *  whether the caller is authenticated, so it must never become a 401. */
  | { kind: "unavailable"; reason: string };

async function resolveSpacesIdentity(req: Request): Promise<SpacesIdentity> {
  const cached = (req as unknown as Record<symbol, SpacesIdentity | undefined>)[SPACES_IDENTITY];
  if (cached !== undefined) return cached;

  const identity = await resolveSpacesIdentityUncached(req);
  (req as unknown as Record<symbol, SpacesIdentity | undefined>)[SPACES_IDENTITY] = identity;
  return identity;
}

/**
 * The Claw user this browser request's own Spaces session names: undefined when it names none,
 * "unavailable" when Spaces could not be asked. Only the session counts, never a delegation or a
 * service caller: for routes a browser reaches by navigation, such as an OAuth sign-in's last step.
 */
export async function signedInUserId(req: Request): Promise<string | undefined | "unavailable"> {
  const identity = await resolveSpacesIdentity(req);
  if (identity.kind === "unavailable") return "unavailable";
  if (identity.kind !== "user") return undefined;
  // As requireAuth: a user new to this workspace gets their link to the Claw user first.
  await ensureUserExists(identity.userId, "require-auth", undefined, { signedInTo: identity.workspaceId }).catch((err) => {
    log.warn(`[require-auth] ensureUserExists(${identity.userId}) failed:`, err instanceof Error ? err.message : err);
  });
  try {
    return (await resolveClawUserIdForSpacesIdentity(identity.userId, identity.workspaceId)) ?? identity.userId;
  } catch {
    return "unavailable";
  }
}

/** Whether a 401/403 from Spaces is its refusal of the user's token (it carries a `code`), not of the caller. */
async function refusedTheUser(res: Response_): Promise<boolean> {
  const body = (await res.json().catch(() => null)) as { code?: unknown } | null;
  return typeof body?.code === "string" && body.code.length > 0;
}

async function resolveSpacesIdentityUncached(req: Request): Promise<SpacesIdentity> {
  // The caller's Claw session token (lib/spaces-session.ts): Spaces checks it and says who it names.
  const clawSession = clawSessionToken(req);
  if (!clawSession) return { kind: "anonymous" };

  let res: Response_;
  try {
    res = await internalFetch(`${CONFIG.spacesInternalUrl}${CLAW_SESSION_PATH}`, {
      method: "GET",
      headers: { [CLAW_SESSION_HEADER]: clawSession, ...serviceAuthHeaders("xyne-spaces", "GET", CLAW_SESSION_PATH) },
      signal: AbortSignal.timeout(SPACES_ME_TIMEOUT_MS),
    });
  } catch (err) {
    // Timed out or unreachable: who the caller is is unknown, which must never become a 401.
    const reason = err instanceof Error && err.name === "TimeoutError" ? "timeout" : "unreachable";
    log.warn(`[require-auth] /api/auth/me ${reason}: ${err instanceof Error ? err.message : String(err)}`);
    return { kind: "unavailable", reason };
  }

  // Only 401/403 is Spaces saying "not you"; any other failure (5xx, 429) leaves it unknown.
  if (res.status === 401 || res.status === 403) {
    // Spaces first checks claw-auth's own assertion, and refuses that without a `code` (a key not
    // yet known to it, say). That says nothing about the user.
    if (!(await refusedTheUser(res))) {
      log.warn(`[require-auth] ${CLAW_SESSION_PATH} refused claw-auth's assertion (${res.status})`);
      return { kind: "unavailable", reason: "service_assertion_refused" };
    }
    return { kind: "anonymous" };
  }
  if (!res.ok) {
    log.warn(`[require-auth] /api/auth/me upstream ${res.status}`);
    return { kind: "unavailable", reason: `upstream_${res.status}` };
  }

  const me = SpacesMe.safeParse(await res.json().catch(() => null)).data;
  if (!me) return { kind: "anonymous" };
  const { id, workspaceId: activeWorkspaceId, memberId } = me.user;
  // The runs this person starts here act as the workspace's agents (lib/bot-notes.ts).
  if (activeWorkspaceId) void keepPersonBotNote(clawSession, activeWorkspaceId);
  return {
    kind: "user",
    userId: id,
    ...(activeWorkspaceId ? { workspaceId: activeWorkspaceId } : {}),
    ...(memberId ? { orgMemberId: memberId } : {}),
  };
}

/**
 * Terminal response for a request that produced no identity.
 *
 * 503 when Spaces could not be reached: the caller may well be perfectly
 * logged in, so this is a liveness failure and must not read as an auth
 * failure. `Retry-After` tells well-behaved clients to come back rather than
 * treat it as terminal.
 */
function denyUnverified(res: Response, identity: SpacesIdentity, unauthorizedMessage: string): void {
  if (identity.kind === "unavailable") {
    res.setHeader("Retry-After", "1");
    res.status(503).json({
      success: false,
      error: "Authentication service unavailable",
      code: "AUTH_UPSTREAM_UNAVAILABLE",
      reason: identity.reason,
    });
    return;
  }
  res.status(401).json({ success: false, error: unauthorizedMessage });
}

function headerValue(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * Stamp a VERIFIED Spaces session identity onto the request: the canonical Claw
 * id in `x-user-id`, the raw workspace identity retained on the `x-spaces-*` side
 * headers, then phase-1 org context. Call only after the session has been
 * authenticated by Spaces /api/auth/me — from here on the `x-spaces-*` headers
 * are server-asserted (entry stripping removed any client-supplied copies).
 * Resolution failures degrade to the raw Spaces id rather than breaking the
 * request (historic fail-open behavior); `logPrefix` tags that warn path.
 * Returns whether the person has a Claw user; undefined when that could not be read.
 */
async function stampVerifiedIdentity(
  req: Request,
  identity: VerifiedSpacesIdentity | undefined,
  logPrefix: string,
  via: VerifiedVia,
): Promise<boolean | undefined> {
  const userId = identity?.userId;
  if (!userId) return undefined;
  let known: boolean | undefined;
  // /auth/me has already authenticated the session and selected its active
  // workspace. Use that verified value—not the inbound header—to resolve the
  // workspace-scoped source identity to the canonical Claw user.
  let clawUserId: string | undefined;
  try {
    clawUserId = await resolveClawUserIdForSpacesIdentity(userId, identity?.workspaceId);
    known = !!clawUserId;
  } catch (err) {
    log.warn(`${logPrefix} resolveClawUserIdForSpacesIdentity(${userId}) failed:`, err instanceof Error ? err.message : err);
  }
  req.headers["x-spaces-user-id"] = userId;
  if (identity?.workspaceId) req.headers["x-spaces-workspace-id"] = identity.workspaceId;
  if (identity?.orgMemberId) req.headers["x-spaces-org-member-id"] = identity.orgMemberId;
  req.headers["x-user-id"] = clawUserId ?? userId;
  // Phase-1 org context (additive; requireAuth family only).
  rememberUser(req, clawUserId ?? userId, await attachOrgContext(req, clawUserId ?? userId), via);
  return known;
}

/**
 * Continue as the person of a verified Spaces session. A person new to Claw is linked first
 * (users-jit.ts). One who can't be is refused, unless the route takes them without a Claw user:
 * 409 when they have none or are in no active org, 503 when that could not be checked.
 */
async function enterSession(
  req: Request,
  res: Response,
  next: NextFunction,
  identity: VerifiedSpacesIdentity,
  logPrefix: string,
  linkRequired: boolean,
): Promise<void> {
  let checked = true;
  await ensureUserExists(identity.userId, "require-auth", undefined, { signedInTo: identity.workspaceId }).catch((err) => {
    checked = false;
    log.warn(`${logPrefix} ensureUserExists(${identity.userId}) failed:`, err instanceof Error ? err.message : err);
  });
  const linked = await stampVerifiedIdentity(req, identity, logPrefix, "session");
  if (linked === false && linkRequired) {
    if (checked) denyNotLinked(req, res, identity.userId);
    else denyUnverified(res, { kind: "unavailable", reason: "claw_link_unchecked" }, "");
    return;
  }
  await continueAsVerifiedUser(req, res, () => {
    if (!linkRequired || !linked || isPersonInOrg(principalOf(req))) next();
    else denyNoOrg(req, res);
  });
}

/** The answer for a signed-in person whose org is closed or who has left it. 409, as denyNotLinked. */
function denyNoOrg(req: Request, res: Response): void {
  log.warn(`[require-auth] user in no active org: ${req.method} ${requestPath(req)} refused`);
  res.status(409).json({
    success: false,
    error: "Your account isn't in an active organization in Claw. Ask an organization admin to add you.",
    code: "NOT_IN_ORG",
  });
}

/**
 * The answer for a signed-in person with no Claw user (users-jit.ts logs why). 409, as elsewhere for
 * "no Claw account": the session is fine (not 401), and the dashboard words every 403 its own way.
 */
function denyNotLinked(req: Request, res: Response, spacesUserId: string): void {
  log.warn(`[require-auth] no Claw user for Spaces user ${spacesUserId}: ${req.method} ${requestPath(req)} refused`);
  res.status(409).json({
    success: false,
    error: "Your account isn't linked to Claw yet. Try again in a minute; if it keeps happening, contact your admin.",
    code: "NOT_LINKED_TO_CLAW",
  });
}

/** Drop every caller-supplied user/identity header: the request then names no user. */
function clearUserPin(req: Request): void {
  verifiedUsers.delete(req);
  delete req.headers["x-user-id"];
  delete req.headers["x-spaces-user-id"];
  delete req.headers["x-spaces-workspace-id"];
  delete req.headers["x-spaces-org-member-id"];
}

// The delegation verified for this request: auth is stacked (mount level and per
// route), and a bound token's jti may be claimed only once.
type DelegationOutcome = Awaited<ReturnType<typeof verifySpacesDelegation>> | "replay" | "unavailable";
const verifiedDelegations = new WeakMap<Request, { raw: string; outcome: DelegationOutcome }>();

async function verifiedDelegation(req: Request, raw: string): Promise<DelegationOutcome> {
  const memo = verifiedDelegations.get(req);
  if (memo?.raw === raw) return memo.outcome;
  let outcome: DelegationOutcome = await verifySpacesDelegation(raw, {
    method: req.method,
    url: req.originalUrl ?? req.url,
    rawBody: (req as unknown as { rawBody?: Buffer }).rawBody ?? Buffer.alloc(0),
  });
  if (typeof outcome !== "string") {
    const claim = await claimDelegationJti(outcome.jti);
    if (claim !== "fresh") outcome = claim;
  }
  verifiedDelegations.set(req, { raw, outcome });
  return outcome;
}

/** The person Spaces' delegation on this request names (and its workspace, when it names one); why not, when it has no valid one. */
export async function delegatedPerson(req: Request): Promise<{ spacesUserId: string; workspaceId?: string } | "rejected" | "unavailable"> {
  const raw = headerValue(req, DELEGATION_HEADER);
  const delegation = raw ? await verifiedDelegation(req, raw) : "missing";
  if (typeof delegation !== "string") return delegation;
  log.warn(`[require-auth] delegation token rejected (${delegation}) ${req.method} ${req.originalUrl ?? req.url}`);
  return delegation === "unavailable" ? "unavailable" : "rejected";
}

/**
 * Identity from a signed token, or undefined when the request carries none.
 *
 * - `x-spaces-delegation`: ES256 JWT minted by the Spaces backend for one user
 *   and one action (lib/spaces-delegation.ts). The user is its `sub`.
 *
 * A run token (`x-session-token`) is not read here: a running agent acts for its
 * user only on routes guarded by requireAgentRun.
 *
 * Returns "rejected" when a token is present but fails verification.
 */
async function resolveSignedIdentity(req: Request): Promise<"rejected" | "unavailable" | "delegation" | undefined> {
  const delegationRaw = headerValue(req, DELEGATION_HEADER);
  if (delegationRaw) {
    const delegation = await verifiedDelegation(req, delegationRaw);
    if (typeof delegation === "string") {
      log.warn(`[require-auth] delegation token rejected (${delegation}) ${req.method} ${requestPath(req)}`);
      return delegation === "unavailable" ? "unavailable" : "rejected";
    }
    clearUserPin(req);
    // The token's workspace mapping is registered or confirmed from what Spaces signed into it; a
    // workspace mapped to another org refuses the token.
    if (delegation.workspaceId && delegation.workspace) {
      try {
        await resolveWorkspaceOrg(delegation.workspaceId, delegation.workspace);
      } catch (err) {
        log.warn(`[require-auth] delegation workspace ${delegation.workspaceId} not confirmed: ${err instanceof Error ? err.message : err}`);
        return err instanceof HttpError ? "rejected" : "unavailable";
      }
    }
    await ensureUserExists(delegation.spacesUserId, "require-auth", undefined, { signedInTo: delegation.workspaceId }).catch((err) => {
      log.warn(`[require-auth] ensureUserExists(${delegation.spacesUserId}) for delegation failed:`, err instanceof Error ? err.message : err);
    });
    await stampVerifiedIdentity(
      req,
      { userId: delegation.spacesUserId, ...(delegation.workspaceId ? { workspaceId: delegation.workspaceId } : {}) },
      "[require-auth:delegation]",
      "delegation",
    );
    log.debug?.(`[require-auth] delegation kid=${delegation.keyId} jti=${delegation.jti ?? "-"} purpose=${delegation.purpose ?? "-"}`);
    return "delegation";
  }

  return undefined;
}

/**
 * Express middleware that verifies the caller's identity.
 *
 * Accepts auth via (in priority order):
 * 1. The Claw session token, checked by Spaces (/api/auth/me)
 * 2. A Spaces delegation token (`x-spaces-delegation`, Spaces-signed, per user
 *    and action). The user comes from the token only.
 * 3. A service assertion (lib/service-assertion.ts) from the runtime or Spaces,
 *    with no user token: authenticates the service and names no user (every
 *    caller-supplied identity header is dropped).
 *
 * On success, ensures `req.headers["x-user-id"]` is set so downstream code works unchanged.
 */
export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  stripClientOrgHeaders(req);
  // 1. The Claw session token, checked by Spaces.
  const identity = await resolveSpacesIdentity(req);
  const spacesIdentity = identity.kind === "user" ? identity : undefined;
  const userId = spacesIdentity?.userId;
  if (userId) {
    await enterSession(req, res, next, spacesIdentity, "[require-auth]", true);
    return;
  }

  // 2. Signed identity: a Spaces delegation token names the user; no header or
  // body field the caller chose can. A token that is
  // present but invalid is rejected outright.
  const signed = await resolveSignedIdentity(req);
  if (signed === "unavailable") {
    res.status(503).json({ success: false, error: "Service authentication unavailable" });
    return;
  }
  if (signed === "rejected") {
    res.status(401).json({ success: false, error: "Invalid or expired identity token" });
    return;
  }
  if (signed) {
    await continueAsVerifiedUser(req, res, next);
    return;
  }

  // 3. A service with no user: proves which service is calling, names no user.
  const service = await authenticateCaller(req, ["xyne-claw", "xyne-spaces"]);
  if (service === "unavailable") {
    res.status(503).json({ success: false, error: "Service authentication unavailable" });
    return;
  }
  if (service !== "missing" && service !== "rejected") {
    clearUserPin(req);
    enterAs(req, servicePrincipal(service), next);
    return;
  }

  // 4. No valid auth. A Spaces lookup that never completed is reported as 503,
  // not 401 — see denyUnverified.
  denyUnverified(res, identity, "Authentication required");
}

/**
 * For routes a running agent calls on behalf of its user: the caller must be
 * the runtime by service assertion, and the user comes only from
 * the run's session token (`x-session-token`), which claw-auth issued. Sets
 * x-user-id and req.session from the token. Use after (or instead of)
 * requireRuntime; it verifies the assertion itself if not already done.
 */
export async function requireAgentRun(req: Request, res: Response, next: NextFunction): Promise<void> {
  await enterAgentRun(req, res, next, false);
}

/** requireAgentRun, also after the run ended: for a report an agent it called may finish later than it. */
export async function requireAgentRunOrEnded(req: Request, res: Response, next: NextFunction): Promise<void> {
  await enterAgentRun(req, res, next, true);
}

async function enterAgentRun(req: Request, res: Response, next: NextFunction, mayHaveEnded: boolean): Promise<void> {
  const caller = await authenticateCaller(req, ["xyne-claw"]);
  if (caller === "unavailable") {
    res.status(503).json({ success: false, error: "Service authentication unavailable" });
    return;
  }
  if (caller === "missing" || caller === "rejected") {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }
  const run = verifySessionToken(headerValue(req, "x-session-token") ?? "");
  if (typeof run === "string") {
    log.warn(`[require-agent-run] run token rejected (${run}) ${req.method} ${requestPath(req)}`);
    res.status(401).json({ success: false, error: "Run token required" });
    return;
  }
  try {
    if (!mayHaveEnded && (await runEnded(run))) {
      log.warn(`[require-agent-run] run token rejected (run-ended) ${req.method} ${requestPath(req)}`);
      res.status(401).json({ success: false, error: "Run token required" });
      return;
    }
  } catch (err) {
    log.warn("[require-agent-run] run lookup failed:", err instanceof Error ? err.message : err);
    res.setHeader("Retry-After", "1");
    res.status(503).json({ success: false, error: "Authentication service unavailable", code: "AUTH_UPSTREAM_UNAVAILABLE" });
    return;
  }
  clearUserPin(req);
  req.headers["x-user-id"] = run.uid;
  req.session = {
    userId: run.uid,
    sessionId: run.sid,
    ...(run.aslug ? { agentSlug: run.aslug } : {}),
    ...(run.appid ? { spacesAppId: run.appid } : {}),
    ...(run.conv ? { sessionConversationId: run.conv } : {}),
    runIssuedAt: run.oiat ?? run.iat,
  };
  const orgId = await attachOrgContext(req, run.uid);
  rememberUser(req, run.uid, orgId, "run-token");
  await enterBuilt(req, res, next, () => runPrincipalFor(req, run, orgId));
}

/**
 * Per-run authentication for pod result callbacks. Layered AFTER requireRuntime:
 * the service assertion proves "the runtime sent this", this proves "for THIS run". The
 * pod attaches the run's sessionToken as `x-session-token`; we verify it binds to
 * the run's sessionId. The sessionId lives in different places per route (path
 * param vs body), so the caller supplies an extractor.
 */
/** The run a result callback's token names (set by requireResultToken): its session, user and agent. */
export function resultRun(res: Response): SessionTokenPayload {
  return res.locals["resultRun"] as SessionTokenPayload;
}

export function requireResultToken(getSessionId: (req: Request) => string | string[] | undefined) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const raw = getSessionId(req);
    const sid = (Array.isArray(raw) ? raw[0] : raw) ?? "";
    const check = checkResultCallbackToken(req.headers["x-session-token"] as string | undefined, sid);
    if (!check.ok) {
      log.warn(`[result-token] rejecting result (session=${sid || "?"}): ${check.reason}`);
      res.status(401).json({ success: false, error: `session token ${check.reason}` });
      return;
    }
    // The run the token names, for the route to take its user from (resultRun); the rest of the
    // request acts as that run.
    res.locals["resultRun"] = check.run;
    await enterBuilt(req, res, next, () => runPrincipalFor(req, check.run));
  };
}

/**
 * Stricter form of requireAuth: ONLY accepts a verified Claw session token.
 * Rejects service assertions and run tokens.
 *
 * Use this on routes whose semantics are "act on behalf of *this specific
 * user* identified by their session". Digital Twin is the canonical case —
 * the routes write/read deeply personal data keyed off x-user-id, and an
 * S2S caller setting x-user-id to a victim ID would let an internal service
 * (or anyone holding the S2S key) impersonate any user.
 *
 * requireAuth's permissiveness is appropriate for routes that derive user
 * identity from the request body and cross-check (most existing routes do).
 * For Digital Twin we treat x-user-id as authoritative identity, so the
 * stricter middleware closes the loop.
 */
export async function requireUserAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  await enterUserSession(req, res, next, true);
}

/**
 * requireUserAuth for the few routes a person may use without a Claw user, because something else
 * grants the access: a design's link, or Spaces' own check of a canvas. They then have no org.
 */
export async function requireSpacesUser(req: Request, res: Response, next: NextFunction): Promise<void> {
  await enterUserSession(req, res, next, false);
}

async function enterUserSession(req: Request, res: Response, next: NextFunction, linkRequired: boolean): Promise<void> {
  stripClientOrgHeaders(req);
  const identity = await resolveSpacesIdentity(req);
  const spacesIdentity = identity.kind === "user" ? identity : undefined;
  const userId = spacesIdentity?.userId;
  if (!userId) {
    denyUnverified(res, identity, "User session required");
    return;
  }
  await enterSession(req, res, next, spacesIdentity, "[require-user-auth]", linkRequired);
}
