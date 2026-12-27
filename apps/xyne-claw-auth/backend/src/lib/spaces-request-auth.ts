/**
 * The Claw user token Spaces gives a run it starts for a person (a header, or a mention
 * event's payload): kept by run id in Redis for that run's Spaces calls (mcp/runner.ts), never in
 * Postgres, logs, prompts or responses.
 */
import type { IncomingHttpHeaders } from "node:http";
import { decodeJwt } from "jose";
import { z } from "zod";
import { createLogger } from "../logger.js";
import { redisService } from "../redis.js";
import type { SpacesAuthContext } from "xyne-claw-shared/mcp/xyne-spaces-client";
import { getWorkspaceIdForUser } from "./spaces-db.js";

const log = createLogger("spaces-request-auth");

/** The header Spaces sends a run's Claw user token in (apps/backend services/clawUserToken.ts). */
export const CLAW_USER_TOKEN_HEADER = "x-xyne-claw-user-token";
/**
 * How long a run's token is kept: a run token's life. Spaces mints it to last longer than this
 * (CLAW_USER_JWT_TTL_SECONDS), so a long run keeps its person to the end.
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
