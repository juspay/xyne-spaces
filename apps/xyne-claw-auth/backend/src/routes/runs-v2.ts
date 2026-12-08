/**
 *
 * Human explanation of this file :
 *
 * POST /claw/api/v2/runs — the one door for a caller that carries a CREDENTIAL.
 *
 * Every other run-start belongs to a surface (Spaces, Slack, WhatsApp) and
 * proves itself with that surface's evidence. This one is for callers that
 * authenticate as a person: a Spaces session cookie, a delegation token, or a
 * run token. Identity comes from that credential and from nowhere else.
 *
 * What it refuses, and why each matters :
 *
 *   no credential            -> 401. A run that names nobody is not startable.
 *   unknown body key         -> 400. A typo'd field used to be silently ignored,
 *                               so a caller could believe it had set something.
 *   a `__`-prefixed key      -> 400. Those are the run layer's own internal
 *                               flags (e.g. __skipUserMessagePersist); a client
 *                               must not be able to reach them.
 *   identity in the body     -> 400, by the boundary. Identity is an argument.
 *   any privileged field     -> 400, by the boundary. The `user` actor grants
 *                               none, so eventType, triggerSource,
 *                               providerConfigs and agentConfig are all refused.
 *
 * The checks after the first two are NOT implemented here. They come from
 * lib/run-boundary.ts, the same code every surface goes through, so this door
 * cannot drift from the others. The only thing this file owns is the allowlist
 * and turning a credential into a sealed actor.
 *
 */

import { Router, type Request, type Response } from "express";
import { actorForCredential } from "../lib/run-actor.js";
import { startBoundedRun } from "../lib/run-boundary.js";
import { createLogger } from "../logger.js";
import { verifiedUser } from "../middleware/require-auth.js";

const log = createLogger("runs-v2");

/**
 * The body keys this door accepts. An allowlist, not a denylist: a new field
 * added anywhere else in the run layer must be considered here before a client
 * can send it, which is the opposite of the old pass-through.
 *
 * Deliberately small. Identity is not here (it is an argument), and neither is
 * any gated field — the `user` actor is granted none, so listing them would
 * only move the refusal from this check to the boundary's. Widen when a
 * migrated caller proves it needs a field, not in anticipation.
 */
const ACCEPTED_BODY_FIELDS: readonly string[] = [
  "task",
  "agentSlug",
  "conversationId",
  "context",
  "mode",
  "fastMode",
  "idempotencyKey",
  "compactBeforeRun",
  "provider",
  "providerOrder",
  "providerOverride",
  "attachments",
  "projectId",
  "projectName",
];

/** Internal-only flags the run layer sets for itself. */
const INTERNAL_PREFIX = "__";

export function refuseUnacceptedKeys(
  body: Record<string, unknown>,
): { status: number; error: string } | undefined {
  const internal = Object.keys(body).filter((k) => k.startsWith(INTERNAL_PREFIX));
  if (internal.length > 0) {
    return {
      status: 400,
      error: `these fields are internal to the run layer and cannot be sent: ${internal.sort().join(", ")}`,
    };
  }
  // Identity and gated fields are named in the error the BOUNDARY gives, which
  // says why they are refused rather than merely that they are unknown. So they
  // are excluded here and left to it.
  const unknown = Object.keys(body).filter(
    (k) => !ACCEPTED_BODY_FIELDS.includes(k) && !isBoundaryRefusedKey(k),
  );
  if (unknown.length > 0) {
    return { status: 400, error: `unknown fields: ${unknown.sort().join(", ")}` };
  }
  return undefined;
}

/**
 * Keys the boundary refuses with a reason of its own. Kept out of the
 * unknown-field error so a caller sending `providerConfigs` is told it is not
 * accepted for its actor, rather than that it does not exist.
 */
function isBoundaryRefusedKey(key: string): boolean {
  return (
    ["userId", "userName", "userEmail", "orgId", "workspaceId", "spacesUserId", "senderId"].includes(key) ||
    ["providerConfigs", "agentConfig", "callbackUrl", "progressUrl", "eventType", "triggerSource", "sessionToken"].includes(key) ||
    ["recordingRefs", "slackDelivery", "channelDelivery", "awakening", "skills"].includes(key)
  );
}

const router = Router();

router.post("/", async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;

  // Identity first: a request that names nobody is refused before its shape is
  // considered, so a malformed body from an unauthenticated caller cannot be
  // told apart from a well-formed one.
  const who = verifiedUser(req);
  const actor = actorForCredential({ userId: who?.userId, orgId: who?.orgId });
  if (!actor.ok) {
    log.warn(`[runs-v2] refused: ${actor.error}`);
    res.status(actor.status).json({ success: false, error: actor.error });
    return;
  }

  const unaccepted = refuseUnacceptedKeys(body);
  if (unaccepted) {
    log.warn(`[runs-v2] refused body: ${unaccepted.error}`);
    res.status(unaccepted.status).json({ success: false, error: unaccepted.error });
    return;
  }

  const started = await startBoundedRun({
    actor: actor.actor,
    // The subject IS the authenticated user. Taken from the same verified pair
    // the actor was sealed from, so the boundary's self-check compares two
    // values with one origin rather than trusting a second source.
    subject: { userId: actor.actor.userId, orgId: who!.orgId! },
    body,
  });

  if (!started.ok) {
    res.status(started.status).json({ success: false, error: started.error });
    return;
  }
  res.status(200).json({
    success: true,
    sessionId: started.sessionId,
    ...(started.queued ? { queued: true } : {}),
    ...(typeof started.queuePosition === "number" ? { queuePosition: started.queuePosition } : {}),
  });
});

export { router as runsV2Router };
