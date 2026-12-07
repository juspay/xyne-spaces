/**
 *
 * Human explanation of this file :
 *
 * The one door a Spaces run goes through.
 *
 * dispatchSpacesRun  -> start a run, get a sessionId back
 * prepareSpacesRun   -> the same, but stop at the prepared run so the caller
 *                       can open the SSE stream itself
 *
 * Both run the SAME body checks and hand the SAME shape to the run layer, as
 * shared functions rather than copies, so the JSON and streaming paths cannot
 * drift apart.
 *
 * What this door checks, in order :
 *
 *   1. the body carries no identity        -> identity is an argument, not a field
 *   2. the body carries no privileged field the actor was not granted
 *   3. eventType is one of the actor's values, not merely a granted field name
 *   4. triggerSource likewise
 *
 * Why 3 and 4 check the VALUE and not just the field name : eventType decides
 * whether the run layer skips the conversation-ownership check, so being
 * allowed to send the field is not the same as being allowed to send
 * "automation". A replayed run's value arrives from a stored record rather
 * than a literal, so an allowlist is what turns an unbounded stored string
 * into one of a known few.
 *
 * The actor is a VerifiedActor — one lib/run-actor.ts sealed after verifying
 * evidence. There is no way to construct one here, which is the point.
 *
 */

import {
  capabilitiesFor,
  PRIVILEGED_BODY_FIELDS,
  type ActorCapabilities,
  type VerifiedActor,
} from "../../lib/run-actor.js";
import { prepareRun, startRun, type PreparedRun } from "../../lib/start-run.js";
import { createLogger } from "../../logger.js";
import type { SpacesAuthContext } from "../../mcp/servers/xyne-spaces-client.js";
import { rejectIdentityFields, stripIdentityFields, TRUST_BEARING_FIELDS } from "./schema.js";

const log = createLogger("spaces-dispatch");

const EVENT_TYPE = "eventType";
const TRIGGER_SOURCE = "triggerSource";

/** Every field whose presence needs a grant: the privileged ones plus the trust-bearing ones. */
export const GATED_BODY_FIELDS: readonly string[] = [
  ...new Set<string>([...PRIVILEGED_BODY_FIELDS, ...TRUST_BEARING_FIELDS]),
];

export interface SpacesDispatchInput {
  actor: VerifiedActor;
  body: Record<string, unknown>;
  resolveSpacesAuth?: ((userId: string) => Promise<SpacesAuthContext | undefined>) | undefined;
}

export type SpacesDispatchResult =
  /** `queued`/`queuePosition` are forwarded from the run layer rather than
   *  dropped: the Spaces webhook reports both back to the caller, so swallowing
   *  them here would silently change what a busy conversation answers. */
  | { ok: true; sessionId: string; queued?: boolean; queuePosition?: number }
  | { ok: false; status: number; error: string };

export type SpacesPrepareResult =
  | { ok: true; prepared: PreparedRun }
  | { ok: false; status: number; error: string };

/**
 * The four body checks, in order, shared by both entry points so the JSON and
 * streaming paths can never drift. Returns a refusal, or undefined to pass.
 */
function refuseBody(input: SpacesDispatchInput, caps: ActorCapabilities): { status: number; error: string } | undefined {
  const rejected = rejectIdentityFields(input.body);
  if (!rejected.ok) {
    log.warn(`[spaces-dispatch] refused dispatch body carrying identity fields: ${rejected.offending.join(", ")}`);
    return { status: rejected.status, error: rejected.error };
  }

  const overreach = GATED_BODY_FIELDS.filter(
    (f) => input.body[f] !== undefined && !caps.privilegedFields.includes(f),
  );
  if (overreach.length > 0) {
    log.warn(`[spaces-dispatch] ${input.actor.kind} actor sent privileged fields it is not granted: ${overreach.join(", ")}`);
    return {
      status: 400,
      error: `these fields are not accepted for a ${input.actor.kind} run: ${overreach.join(", ")}`,
    };
  }

  // A granted field is not a blank cheque on its value. Compared as a string,
  // never coerced into one: String(["automation"]) is "automation", so coercing
  // would accept a value the run layer's own strict comparisons read differently.
  const eventType = input.body[EVENT_TYPE];
  if (eventType !== undefined && (typeof eventType !== "string" || !caps.eventTypes.includes(eventType))) {
    log.warn(`[spaces-dispatch] ${input.actor.kind} actor sent eventType it is not granted: ${String(eventType)}`);
    return {
      status: 400,
      error: `eventType "${String(eventType)}" is not accepted for a ${input.actor.kind} run`,
    };
  }

  // Same reasoning, and the same no-coercion rule. This runs AFTER the
  // field-name check above, so an actor with an empty allowlist has already
  // been refused — this narrows the two surfaces that are granted the field.
  const triggerSource = input.body[TRIGGER_SOURCE];
  if (triggerSource !== undefined && (typeof triggerSource !== "string" || !caps.triggerSources.includes(triggerSource))) {
    log.warn(`[spaces-dispatch] ${input.actor.kind} actor sent triggerSource it is not granted: ${String(triggerSource)}`);
    return {
      status: 400,
      error: `triggerSource "${String(triggerSource)}" is not accepted for a ${input.actor.kind} run`,
    };
  }

  return undefined;
}

/**
 * The StartRunInput both entry points hand to the run layer.
 *
 * The ACTOR goes through, not the capabilities it implies: the run layer
 * re-derives those from the actor itself, so there is no boolean in transit
 * for anything to tamper with. Identity is stripped from the body for the same
 * reason — it travels as an argument.
 */
function runInput(input: SpacesDispatchInput, caps: ActorCapabilities, wantsSse: boolean) {
  return {
    body: stripIdentityFields(input.body),
    isInternalRun: caps.runShaping,
    wantsSse,
    actor: input.actor,
    authenticatedUserId: input.actor.userId,
    headerOrgId: input.actor.orgId,
    ...(input.resolveSpacesAuth ? { resolveSpacesAuth: input.resolveSpacesAuth } : {}),
  };
}

export async function dispatchSpacesRun(input: SpacesDispatchInput): Promise<SpacesDispatchResult> {
  const caps = capabilitiesFor(input.actor);
  const refusal = refuseBody(input, caps);
  if (refusal) return { ok: false, ...refusal };

  const started = await startRun(runInput(input, caps, false));
  if (!started.ok) {
    return { ok: false, status: started.status, error: started.error };
  }
  return {
    ok: true,
    sessionId: started.sessionId,
    ...(started.queued ? { queued: true } : {}),
    ...(typeof started.queuePosition === "number" ? { queuePosition: started.queuePosition } : {}),
  };
}

/**
 * The streaming sibling of dispatchSpacesRun, for callers that consume claw's
 * SSE instead of a JSON reply.
 *
 * The only difference is where it stops: this returns the PREPARED run so the
 * caller can open the stream itself. The caller owns what follows — opening the
 * stream, tearing it down on disconnect, and persisting its own run row.
 */
export async function prepareSpacesRun(input: SpacesDispatchInput): Promise<SpacesPrepareResult> {
  const caps = capabilitiesFor(input.actor);
  const refusal = refuseBody(input, caps);
  if (refusal) return { ok: false, ...refusal };

  const preparation = await prepareRun(runInput(input, caps, true));
  if (!preparation.ok) {
    return { ok: false, status: preparation.status, error: preparation.error };
  }
  return { ok: true, prepared: preparation.prepared };
}
