/**
 *
 * Human explanation of this file :
 *
 * Working out WHO a Spaces request is from, and gathering the credentials a
 * run will need later to call back into Spaces.
 *
 * resolveSpacesActor          -> the acting user+org, or 401
 * resolveSpacesAuthFromRequest-> credentials the run uses to read Spaces data
 * extractSpacesWorkspaceId    -> which workspace this request is in
 * extractSpacesUserToken      -> the user's Spaces JWT, wherever it is hiding
 * extractSpacesSessionId      -> the session id, same
 *
 * Why the extract* helpers look over-complicated : the same value can arrive
 * several ways depending on how old the caller is, so each one walks a
 * precedence list. The rule that matters is which source wins.
 *
 * For the workspace id :
 *   x-spaces-workspace-id  <- VERIFIED. requireAuth derived it from the
 *                             session, so it wins over everything.
 *   x-workspace-id         <- client-supplied convenience
 *   xyne_last_workspace    <- cookie fallback
 *
 * The verified header must win, because the other two are things a client can
 * simply type. The same reasoning applies to the user id.
 *
 */

import type { Request } from "express";
import { CONFIG } from "../../config.js";
import { getWorkspaceIdForUser } from "../../lib/spaces-db.js";
import { getRequesterId, getOrgId } from "../../middleware/agent-acl.js";
import type { SpacesAuthContext } from "../../mcp/servers/xyne-spaces-client.js";
import { createLogger } from "../../logger.js";

const log = createLogger("spaces-identity");

export function getCookieValue(req: Request, name: string): string | undefined {
  const cookie = req.headers["cookie"] ?? "";
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return match?.[1] ? decodeURIComponent(match[1]) : undefined;
}

export function extractSpacesUserToken(req: Request): string | undefined {
  const bodyToken = (req.body as { userToken?: string } | undefined)?.userToken;
  if (bodyToken) return bodyToken;

  const authHeader = req.headers["authorization"];
  if (authHeader?.startsWith("Bearer ")) return authHeader.slice(7);

  const lastWorkspace = getCookieValue(req, "xyne_last_workspace");
  if (lastWorkspace) {
    const workspaceToken = getCookieValue(req, `xyne_ws_${lastWorkspace}_token`);
    if (workspaceToken) return workspaceToken;
  }

  const legacy = getCookieValue(req, "google_access_token");
  if (legacy && legacy.split(".").length === 3) return legacy;

  return undefined;
}

export function extractSpacesSessionId(req: Request): string | undefined {
  const header = req.headers["x-session-id"];
  if (typeof header === "string" && header.trim()) return header.trim();
  return getCookieValue(req, "xyne_session") ?? getCookieValue(req, "user_session_id");
}

export function extractSpacesWorkspaceId(req: Request): string | undefined {
  const verifiedHeader = req.headers["x-spaces-workspace-id"];
  if (typeof verifiedHeader === "string" && verifiedHeader.trim()) return verifiedHeader.trim();
  const header = req.headers["x-workspace-id"];
  if (typeof header === "string" && header.trim()) return header.trim();
  return getCookieValue(req, "xyne_last_workspace");
}

export async function resolveSpacesAuth(req: Request, userId: string): Promise<SpacesAuthContext | undefined> {
  const spacesUserIdHeader = req.headers["x-spaces-user-id"];
  const spacesUserId = typeof spacesUserIdHeader === "string" && spacesUserIdHeader.trim()
    ? spacesUserIdHeader.trim()
    : userId;
  const verifiedWorkspaceId = extractSpacesWorkspaceId(req);
  const cookie = req.headers.cookie;
  if (typeof cookie === "string" && cookie.trim()) {
    return {
      cookie,
      baseUrl: CONFIG.spacesInternalUrl,
      ...(verifiedWorkspaceId ? { workspaceId: verifiedWorkspaceId } : {}),
    };
  }

  const token = extractSpacesUserToken(req);
  if (!token) return undefined;
  const sessionId = extractSpacesSessionId(req);
  const workspaceIdFromRequest = verifiedWorkspaceId;
  const workspaceId = workspaceIdFromRequest ?? await getWorkspaceIdForUser(spacesUserId, "agent-chat").catch(() => null) ?? undefined;
  if (!workspaceIdFromRequest && workspaceId) {
    log.info(`[spaces-identity] resolved workspaceId=${workspaceId} from user row for request Spaces auth userId=${userId}`);
  }
  return {
    token,
    baseUrl: CONFIG.spacesInternalUrl,
    ...(sessionId ? { sessionId } : {}),
    ...(workspaceId ? { workspaceId } : {}),
  };
}

/** `kind` is chosen by the call site, never read from a request — that is what
 *  makes it safe to derive privileges from (see capabilitiesFor). */
export type SpacesActor =
  | { kind: "user"; userId: string; orgId: string }
  | { kind: "retry"; userId: string; orgId: string; conversationId: string; agentSlug: string }
  | { kind: "automation"; userId: string; orgId: string; agentSlug: string }
  | { kind: "continuation"; userId: string; orgId: string; agentSlug: string; parentSessionId: string }
  /** A signed-in user driving a run from inside an artifact app. Separate from
   *  "user" for one reason only: it needs an event type the chat surfaces must
   *  never be able to claim. App ownership is settled by resolveAppContext in
   *  the route, so the app's id is not carried here — nothing in the dispatch
   *  boundary would read it. */
  | { kind: "artifactApp"; userId: string; orgId: string; agentSlug: string }
  /**
   * A mention arriving on the signed Spaces webhook. `userId` is the RUN OWNER,
   * which for a USER_MENTIONED twin run is the MENTIONED user — not the person
   * who sent the event. `verifiedSenderId` is that sender, canonicalised from
   * the ES256-verified `sub` claim.
   *
   * Both are resolved server-side; neither is ever read from the request body.
   * The two differ only for twin runs, and what permits a sender to start a run
   * owned by someone else is the route's digital-twin agent gate, NOT the event
   * token — the token names the sender and nothing more.
   */
  | { kind: "spacesMention"; userId: string; orgId: string; agentSlug: string; verifiedSenderId: string }
  /**
   * A click on a flow card the agent posted. `userId` is the card's target —
   * the user the run belongs to — which the route binds to the verified clicker
   * before dispatch (matchesCallerUserId, or same-org for an owner-signed
   * automation card, where the approver deliberately is NOT the owner).
   *
   * `orgId` is omitted on purpose, and that is load-bearing: these call sites
   * send no x-org-id, so the agent lookup resolves from the OWNER's user record
   * today. Pinning the agent's org here instead would change which row a
   * cross-org lookup finds.
   */
  | { kind: "flowCard"; userId: string; orgId?: string; agentSlug: string | undefined }
  /**
   * Accepting an agent-call proposal. Unlike flowCard the run belongs to the
   * CLICKER, and the proof is different too: a visibility ACL scoped to that
   * clicker plus single-use consumption of the card. Kept separate because it
   * is the only one of these paths that sends an eventType.
   */
  | { kind: "agentCall"; userId: string; orgId?: string; agentSlug: string }
  /**
   * A cron or one-shot scheduled job firing. Identity is the job row's owner, so
   * it is relational rather than replayed from a blob — but it is still trusted
   * at fire time without re-checking that the owner retains access.
   *
   * `orgId` is omitted for the same reason as the flow-card arms: this worker
   * sends no x-org-id, so the agent lookup resolves from the owner's record. The
   * job row's own org is NOT the value to pin here.
   */
  | { kind: "scheduledJob"; userId: string; orgId?: string; agentSlug: string }
  /**
   * The scheduled daily brief, fanned out by dailyBriefCron once per opted-in
   * user. Consumes the SSE stream itself rather than registering a callbackUrl,
   * so it owns closing the chat turn — see closeBriefTurn in dailyBrief.ts.
   *
   * `orgId` is omitted deliberately. The HTTP call this replaces sent no
   * x-org-id, so the agent lookup resolved from the OWNER's user record;
   * pinning the brief's org here would change which row that lookup finds.
   * The org still selects the executing agent, upstream of dispatch, via
   * resolveBriefAgentSlug(orgId).
   */
  | { kind: "dailyBriefRun"; userId: string; orgId?: string; agentSlug: string }
  /**
   * A local-harness run failing over to the server — either the watchdog giving
   * up on the device (local-harness.ts) or an approval continuation that can no
   * longer reach it (local-harness-approval.ts).
   *
   * Identity is the LocalHarnessRun row, NOT the stashed body: `userId` is a
   * non-null FK to User and `orgId` was recorded when the run started. The body
   * is a replay of whatever run-stream or agent-chat originally sent, so its
   * identity fields are stripped and never read back.
   */
  | { kind: "harnessFallback"; userId: string; orgId: string; agentSlug: string }
  /**
   * A provider-capacity retry re-dispatching a run after the model came back.
   * Identity is replayed from the BullMQ job row captured at failure time, so
   * nothing here is re-derived — the owner stays whoever the original run
   * belonged to, and is not re-checked for continued access.
   *
   * `orgId` is omitted for the same reason as the arms above, and the job row
   * does carry one: the HTTP call this replaces sent no x-org-id, so the agent
   * lookup resolved from the OWNER's user record. Pinning the row's org here
   * would change which row a cross-org lookup finds.
   */
  | { kind: "providerRetry"; userId: string; orgId?: string; agentSlug: string }
  /**
   * One agent triggering another through the spaces-trigger-agent MCP tool.
   * `userId` is the running session's owner, taken from the HMAC session token
   * that requireSessionToken verified — the strongest provenance of any actor
   * here, and never a body value.
   *
   * `agentSlug` is the TARGET agent, which the route resolves by (org, slug)
   * against the SOURCE agent's org before dispatch. That lookup is the
   * authorization boundary for "may this agent trigger that one"; this arm
   * carries its outcome, it does not re-derive it.
   *
   * `orgId` is omitted: the call site sends no x-org-id, so the agent lookup
   * resolves from the owner's user record rather than the target agent's row.
   */
  | { kind: "agentTrigger"; userId: string; orgId?: string; agentSlug: string }
  /**
   * An experiment epoch or checker run.
   *
   * Identity provenance, stated precisely because it is weaker than it looks:
   * the thread's webhook context supplies a userId, which is persisted to
   * LoopSequenceRun.userId, copied from there into ExperimentRun.userId, and
   * only then read here. Two persisted hops, and NOTHING revalidates at
   * dispatch time that the owner still has access to the agent or the
   * conversation. It is neither freshly verified nor a plain relational lookup
   * of the acting user — it is a replayed identity.
   *
   * `orgId` is omitted: the call site sends no x-org-id, so the agent lookup
   * resolves from the owner's user record. The run row's own org is not the
   * value to pin here.
   */
  | { kind: "experimentRun"; userId: string; orgId?: string; agentSlug: string }
  /**
   * A Xyne AI card continuing its task — an approved write tool, or answers to
   * a question card.
   *
   * `userId` is the card's BAKED TARGET id, not a freshly authenticated user.
   * What makes it safe to act on is the route's per-request gate, which runs
   * before this actor is ever built: the clicker arrives in Flow's signed
   * context and must either match the baked id (matchesCallerUserId) or, for an
   * owner-signed automation card, be in the automation owner's org — both 403
   * fail-closed. So: card-baked and clicker-gated.
   *
   * The conversation is NOT re-checked. Its id also comes off the card, and
   * nothing verifies the actor can reach it — a pre-existing gap shared with
   * every flow-card path, preserved here rather than introduced.
   *
   * `orgId` is omitted: the call site sends no x-org-id, so the agent lookup
   * resolves from the owner's user record — which is the same value the route
   * already computed for its own non-run uses.
   */
  | { kind: "aiCardContinuation"; userId: string; orgId?: string; agentSlug: string }
  /**
   * An unprompted proactivity draft: the Spaces backend asking an agent to
   * answer a question nobody tagged it in.
   *
   * `userId` is the AGENT'S OWN BOT, not a person — `getAgentBotAuth(agent.id,
   * workspaceId).botUserId`, read from a bot-auth row. No human identity exists
   * on this path, so nothing here represents a user's rights.
   *
   * What bounds it, all upstream of this actor: the route is service-only
   * (requireSpacesService), the agent row must be `enabled`, agent privacy must
   * be "everyone may call" (isAgentInvocableBy(config, null)), and the agent
   * must actually be installed in the given workspace or identity resolution
   * 409s. The run also gets its own synthetic conversation, so it never joins a
   * real thread's session.
   *
   * Two things this does NOT bound, stated because they are real:
   *   - the agent lookup is `findFirst({ slug, enabled })` with NO org filter,
   *     so a same-slug collision across orgs resolves arbitrarily. The
   *     workspace-installation check re-scopes it in practice and fails closed,
   *     but the ordering is not deterministic.
   *   - the MCP read-only guard keys on SessionContext.triggerSource, which the
   *     route writes AFTER dispatch — a pre-existing TOCTOU window. The
   *     runtime's own eventType check and the observe-only agentConfig are what
   *     hold if a tool listing wins that race.
   *
   * `orgId` is omitted, and here that is provably value-preserving rather than
   * merely equivalent: ensureUserExists mirrors the bot into agent.orgId before
   * dispatch, so the run layer's resolved.orgId already IS agent.orgId.
   */
  | { kind: "proactivityDraft"; userId: string; orgId?: string; agentSlug: string }
  /**
   * An awakened run — a heartbeat or reflex window. The only actor that may send
   * the `awakening` block, and that block is a capability grant rather than a
   * description (see the dispatch arm).
   *
   * `userId` is the agent's own bot, like proactivityDraft, but resolved more
   * tightly: the worker reads the agent by PRIMARY KEY from the queue job, takes
   * org and config off that row, derives the workspace from it, and then
   * getAgentBotAuth must return a real installation or resolveAgentIdentity
   * throws. Fail-closed by design — the module's own note is that falling back
   * to a user token would mean a background loop acting with a human's
   * credentials.
   *
   * No human triggers it and no human is accountable for it: one repeatable
   * fleet-wide tick fans out to agents. Unlike proactivityDraft there is no
   * "everyone may call" privacy gate, because nothing is invoking it.
   *
   * Its write authority is REAL (observe / reply / act) but never body-chosen:
   * the dispatcher folds the agent row's own policy into
   * agentConfig.toolPermissions via buildWritePermissions. Nothing reads the
   * body's awakening.writePolicy.
   *
   * `orgId` is omitted; ensureUserExists mirrors the bot into agent.orgId before
   * dispatch, so the run layer resolves the same org from the owner's record.
   */
  | { kind: "awakeningRun"; userId: string; orgId?: string; agentSlug: string }
  /**
   * A Slack mention or DM. `userId` is the Spaces user linked to the Slack
   * account, and the route has already refused the run if that user may not
   * invoke the agent (isAgentInvocableBy, before dispatch).
   *
   * One of the two actors granted `triggerSource`, and the only one allowed
   * "slack". It gets `slackDelivery` and NOT `channelDelivery`; channelRun is
   * the mirror. The trigger grant does not grant either block.
   */
  | { kind: "slackMention"; userId: string; orgId?: string; agentSlug: string }
  /**
   * A messaging-channel run — WhatsApp today. Same shape as slackMention, and
   * the same per-request invocability check before dispatch, but its
   * `triggerSource` is the channel key and it delivers through
   * `channelDelivery` rather than Slack.
   */
  | { kind: "channelRun"; userId: string; orgId?: string; agentSlug: string };

export type SpacesActorResult =
  | { ok: true; actor: SpacesActor }
  | { ok: false; status: number; error: string };

export function resolveSpacesActor(req: Request): SpacesActorResult {
  const userId = getRequesterId(req);
  const orgId = getOrgId(req);
  if (!userId || !orgId) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }
  return { ok: true, actor: { kind: "user", userId, orgId } };
}

export async function resolveSpacesAuthFromRequest(
  req: Request,
  userId?: string,
): Promise<SpacesAuthContext | undefined> {
  try {
    // Parse cookies — may be absent, header/Authorization fallbacks still apply.
    const cookieMap = new Map<string, string>();
    const cookies = req.headers.cookie;
    if (cookies) {
      for (const cookie of cookies.split(";")) {
        const [name, ...rest] = cookie.trim().split("=");
        if (name && rest.length > 0) {
          cookieMap.set(name, rest.join("="));
        }
      }
    }

    // Workspace id: VERIFIED x-spaces-workspace-id (requireAuth derived it
    // from the session's active workspace) → x-workspace-id header →
    // xyne_last_workspace cookie. The verified header must win: the others
    // are client-supplied conveniences.
    const verifiedWorkspaceHeader = req.headers["x-spaces-workspace-id"];
    const verifiedWorkspaceId =
      typeof verifiedWorkspaceHeader === "string" && verifiedWorkspaceHeader.trim()
        ? verifiedWorkspaceHeader.trim()
        : undefined;
    const workspaceHeader = req.headers["x-workspace-id"];
    const workspaceId =
      verifiedWorkspaceId ??
      (typeof workspaceHeader === "string" && workspaceHeader.trim()
        ? workspaceHeader.trim()
        : cookieMap.get("xyne_last_workspace"));

    // Token: workspace-scoped JWT → legacy google_access_token JWT → Authorization Bearer
    let token: string | undefined;
    if (workspaceId) {
      const wsToken = cookieMap.get(`xyne_ws_${workspaceId}_token`);
      if (wsToken && wsToken.split(".").length === 3) {
        token = wsToken;
      }
    }
    if (!token) {
      const legacy = cookieMap.get("google_access_token");
      if (legacy && legacy.split(".").length === 3) {
        token = legacy;
      }
    }
    if (!token) {
      const authHeader = req.headers.authorization;
      if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
        token = authHeader.slice(7);
      }
    }

    // Session id: x-session-id header → xyne_session cookie → user_session_id cookie.
    // Spaces' authV2 sets `user_session_id`, not `xyne_session` — checking both
    // keeps legacy callers working while fixing the dominant miss.
    const sessionHeader = req.headers["x-session-id"];
    const sessionId =
      typeof sessionHeader === "string" && sessionHeader.trim()
        ? sessionHeader.trim()
        : (cookieMap.get("xyne_session") ?? cookieMap.get("user_session_id"));

    if (!token && !sessionId) return undefined;

    const spacesUserIdHeader = req.headers["x-spaces-user-id"];
    const spacesUserId = typeof spacesUserIdHeader === "string" && spacesUserIdHeader.trim()
      ? spacesUserIdHeader.trim()
      : userId;
    const effectiveWorkspaceId =
      workspaceId ??
      (spacesUserId ? await getWorkspaceIdForUser(spacesUserId, "require-auth").catch(() => null) : null) ??
      undefined;
    if (!workspaceId && effectiveWorkspaceId) {
      log.info(
        `[run] resolved Spaces workspaceId=${effectiveWorkspaceId} from user row for userId=${userId ?? "unknown"}`,
      );
    }

    return {
      ...(token ? { token } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
    };
  } catch (err) {
    log.warn("[run] Failed to resolve Spaces auth from request:", err);
    return undefined;
  }
}
