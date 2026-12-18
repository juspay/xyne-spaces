/**
 * The Spaces credentials a request carries, for calls a run makes to Spaces as
 * its user: the browser's Claw session token, else the workspace token from the
 * cookie (or a Bearer), the session id and the workspace. `x-spaces-workspace-id` is trusted only because the auth
 * middleware sets it from the verified session and strips any client copy.
 *
 * Also the Claw user token Spaces gives a run it starts for a person (a header, or a mention
 * event's payload): kept by run id in Redis for that run's Spaces calls (mcp/runner.ts), never in
 * Postgres, logs, prompts or responses.
 */
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { decodeJwt } from "jose";
import { z } from "zod";
import { CONFIG } from "../config.js";
import { createLogger } from "../logger.js";
import { redisService } from "../redis.js";
import { SPACES_HOST_OPS, type SpacesHostOp } from "xyne-claw-shared/mcp/protocol";
import type { SpacesAuthContext } from "xyne-claw-shared/mcp/xyne-spaces-client";
import { getWorkspaceIdForUser } from "./spaces-db.js";
import { clawSessionSpacesAuth, clawSessionToken } from "./spaces-session.js";

const log = createLogger("spaces-request-auth");

export async function spacesAuthFromHeaders(
  headers: IncomingHttpHeaders,
  userId?: string,
): Promise<SpacesAuthContext | undefined> {
  try {
    // Parse cookies — may be absent, header/Authorization fallbacks still apply.
    const cookieMap = new Map<string, string>();
    const cookies = headers.cookie;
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
    const verifiedWorkspaceHeader = headers["x-spaces-workspace-id"];
    const verifiedWorkspaceId =
      typeof verifiedWorkspaceHeader === "string" && verifiedWorkspaceHeader.trim()
        ? verifiedWorkspaceHeader.trim()
        : undefined;
    // A Claw session token is the user's only credential: no cookie or Bearer beside it is read.
    const clawSession = clawSessionToken({ headers });
    if (clawSession) return clawSessionSpacesAuth(clawSession, verifiedWorkspaceId);

    const workspaceHeader = headers["x-workspace-id"];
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
      const authHeader = headers.authorization;
      if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
        token = authHeader.slice(7);
      }
    }

    // Session id: x-session-id header → xyne_session cookie → user_session_id cookie.
    // Spaces' authV2 sets `user_session_id`, not `xyne_session` — checking both
    // keeps legacy callers working while fixing the dominant miss.
    const sessionHeader = headers["x-session-id"];
    const sessionId =
      typeof sessionHeader === "string" && sessionHeader.trim()
        ? sessionHeader.trim()
        : (cookieMap.get("xyne_session") ?? cookieMap.get("user_session_id"));

    if (!token && !sessionId) return undefined;

    const spacesUserIdHeader = headers["x-spaces-user-id"];
    const spacesUserId = typeof spacesUserIdHeader === "string" && spacesUserIdHeader.trim()
      ? spacesUserIdHeader.trim()
      : userId;
    const effectiveWorkspaceId =
      workspaceId ??
      (spacesUserId ? await getWorkspaceIdForUser(spacesUserId, "require-auth").catch(() => null) : null) ??
      undefined;
    if (!workspaceId && effectiveWorkspaceId) {
      log.info(
        `[spaces-request-auth] resolved Spaces workspaceId=${effectiveWorkspaceId} from user row for userId=${userId ?? "unknown"}`,
      );
    }

    return {
      ...(token ? { token } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
    };
  } catch (err) {
    log.warn("[spaces-request-auth] Failed to resolve Spaces auth from request:", err);
    return undefined;
  }
}

/** The header Spaces sends a run's Claw user token in (apps/backend services/clawUserToken.ts). */
export const CLAW_USER_TOKEN_HEADER = "x-xyne-claw-user-token";
/**
 * How long a run's token is kept: a run token's life. Its own expiry is left for later, as Spaces
 * leaves it (clawUserTokenClaims), so a long run doesn't drop to the agent's identity midway.
 */
const CLAW_USER_TOKEN_TTL_SECONDS = 6 * 60 * 60;
const runTokenKey = (runId: string) => `claw:run-user-token:${runId}`;

const ClawUserClaims = z.object({ sub: z.string().min(1), workspaceId: z.string().min(1) });

/** A Claw user token's claims, read without verifying: Spaces checks the signature when Claw calls with it. */
function clawUserClaims(token: unknown): z.infer<typeof ClawUserClaims> | undefined {
  if (typeof token !== "string" || !token || token.length > 8192) return undefined;
  try {
    return ClawUserClaims.safeParse(decodeJwt(token)).data;
  } catch {
    return undefined;
  }
}

/**
 * The Claw user token Spaces sent with a run it starts for its signed-in user, taken off the
 * request. Kept only when requireAuth verified the user through Spaces (a session or a delegation:
 * the only branches that set `x-spaces-user-id`) and the token is that user's. An agent card's
 * click names its verified user (the event token) as `spacesUserId`.
 */
export function clawUserTokenFromRequest(
  req: { headers: IncomingHttpHeaders },
  spacesUserId: unknown = req.headers["x-spaces-user-id"],
): string | undefined {
  const token = req.headers[CLAW_USER_TOKEN_HEADER];
  delete req.headers[CLAW_USER_TOKEN_HEADER];
  return typeof spacesUserId === "string" && clawUserClaims(token)?.sub === spacesUserId ? (token as string) : undefined;
}

/**
 * The token a person's mention of an agent carries (`payload.clawUserToken`), taken off the event
 * before anything logs, stores or prompts it; returned only for a mention by `spacesUserId`, the
 * sender the event token names.
 */
export function takeEventClawUserToken(event: unknown, spacesUserId: string): string | undefined {
  const payload = (event as { payload?: unknown } | null)?.payload;
  if (!payload || typeof payload !== "object") return undefined;
  const token = (payload as Record<string, unknown>)["clawUserToken"];
  delete (payload as Record<string, unknown>)["clawUserToken"];
  const mention = (event as { eventType?: unknown }).eventType === "APP_MENTIONED";
  return mention && clawUserClaims(token)?.sub === spacesUserId ? (token as string) : undefined;
}

/** Keeps `token` for run `runId`'s Spaces calls: in Redis, for the run's life. */
export async function rememberRunClawUserToken(runId: string, token: string | undefined): Promise<void> {
  if (!runId || !token || !clawUserClaims(token)) return;
  try {
    await redisService.getConnection().set(runTokenKey(runId), token, "EX", CLAW_USER_TOKEN_TTL_SECONDS);
  } catch {
    log.warn(`[spaces-request-auth] could not keep the Claw user token for run ${runId}`);
  }
}

/** Run `runId`'s Claw user token when it is for `spacesUserId` in `workspaceId`; undefined otherwise. */
export async function runClawUserToken(runId: string, spacesUserId: string, workspaceId: string): Promise<string | undefined> {
  let token: string | null = null;
  try {
    token = await redisService.getConnection().get(runTokenKey(runId));
  } catch {
    log.warn(`[spaces-request-auth] could not read run ${runId}'s Claw user token (Redis)`);
    return undefined;
  }
  const claims = clawUserClaims(token);
  return claims && claims.sub === spacesUserId && claims.workspaceId === workspaceId ? (token as string) : undefined;
}

const HOST_TOKEN_TTL_SECONDS = 900;
const HostTokenClaims = z.object({
  v: z.literal(1),
  call: z.string(),
  user: z.string(),
  ws: z.string(),
  server: z.string(),
  /** The run making the call (its session id): the relay acts as that run. */
  run: z.string().optional(),
  ops: z.array(z.string()),
  exp: z.number(),
});
export type SpacesHostTokenClaims = z.infer<typeof HostTokenClaims>;

const hostTokenMac = (payload: string) =>
  createHmac("sha256", CONFIG.actionSigningKey).update(`spaces-host-token.v1.${payload}`).digest("base64url");

/** The host token of one Spaces tool call's dispatch: only claw-auth mints and verifies it. */
export function mintSpacesHostToken(scope: { user: string; ws: string; server: string; run?: string }): string {
  const claims: SpacesHostTokenClaims = {
    v: 1,
    call: randomUUID(),
    ...scope,
    ops: [...SPACES_HOST_OPS],
    exp: Math.floor(Date.now() / 1000) + HOST_TOKEN_TTL_SECONDS,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${payload}.${hostTokenMac(payload)}`;
}

/** The claims of a host token that is ours, unexpired and allows `op`; undefined otherwise. */
export function verifySpacesHostToken(token: unknown, op: SpacesHostOp): SpacesHostTokenClaims | undefined {
  if (typeof token !== "string") return undefined;
  const [payload, mac, ...rest] = token.split(".");
  if (!payload || !mac || rest.length) return undefined;
  const given = Buffer.from(mac);
  const want = Buffer.from(hostTokenMac(payload));
  if (given.length !== want.length || !timingSafeEqual(given, want)) return undefined;
  let claims: SpacesHostTokenClaims | undefined;
  try {
    claims = HostTokenClaims.safeParse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))).data;
  } catch {
    return undefined;
  }
  return claims && claims.exp > Date.now() / 1000 && claims.ops.includes(op) ? claims : undefined;
}
