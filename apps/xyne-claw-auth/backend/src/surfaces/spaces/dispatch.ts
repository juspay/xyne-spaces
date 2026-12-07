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
import type { BrowserRun } from "../../lib/transit.js";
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

/**
 * Who a run is FOR, as distinct from who started it.
 *
 * The actor is the principal — the caller whose evidence we verified. The
 * subject is the user the run acts as. They are usually the same person and
 * sometimes not: a card someone else posted is actioned by a clicker who is not
 * its owner. Collapsing the two would make the run act as the wrong user, so
 * this is an argument of its own rather than something read off the actor.
 *
 * Every field here must come from TRUSTED SERVER-SIDE STATE — a signed token's
 * claims, a row this service owns. Never from the dispatch body: that is what
 * `rejectIdentityFields` exists to stop.
 */
export interface RunSubject {
  userId: string;
  orgId: string;
  /** Scoping this run's workspace, when the caller has one it can prove. */
  workspaceId?: string | undefined;
}

export interface SpacesDispatchInput {
  /** The verified principal. Decides CAPABILITIES, never identity. */
  actor: VerifiedActor;
  /** Who the run acts for. Decides IDENTITY, never capabilities. */
  subject: RunSubject;
  body: Record<string, unknown>;
  /**
   * The subject's own approval for this run, forwarded UNCHANGED to the run
   * layer, which verifies the signature itself.
   *
   * Not caller-chosen, despite arriving inside an event body: Spaces mints it
   * server-side from a Redis record it wrote (`claw/runApproval.ts`
   * `runApprovalFor`, which returns the signature only when the record's sender
   * is this event's sender), embeds it, and then signs `bh` over those exact
   * bytes. claw-auth checks that hash before anything reads the body, so the
   * approval cannot be added, swapped or stripped without breaking the
   * signature. The boundary neither interprets nor revalidates it.
   */
  browser?: BrowserRun | undefined;
  /**
   * Opt in to resolving this run's providers for the SUBJECT, using the full
   * personal -> agent-order -> agent-level ladder rather than the run layer's
   * agent-only fallback.
   *
   * Off by default, because this boundary is shared: a caller that replays a
   * stored body (the goal refire) needs fresh credentials for the right user,
   * and no other caller should have its resolution changed. The user id is
   * never taken from the caller — it is `subject.userId`, which refuseSubject
   * has already proven equals the actor's own.
   */
  resolveProvidersForSubject?: boolean | undefined;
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
 * May this actor start a run for this subject?
 *
 * S1 — SELF. The only rule implemented. The principal must BE the subject, in
 * both user and org. Proven equality, not an assumption: callers whose subject
 * comes from a stored record are refused here rather than quietly acting as the
 * clicker.
 *
 * Anything else is a 403. There is deliberately no delegated form: proving that
 * one user may act for another needs evidence this service does not yet have,
 * and inventing it is how an authorization bug gets written. A caller that
 * needs delegation must be refused until that evidence exists.
 */
function refuseSubject(input: SpacesDispatchInput): { status: number; error: string } | undefined {
  const { actor, subject } = input;
  if (!subject.userId || !subject.orgId) {
    return { status: 403, error: "a run subject needs both a user and an org" };
  }
  if (subject.userId !== actor.userId) {
    log.warn(`[spaces-dispatch] ${actor.kind} actor may not act for another user`);
    return { status: 403, error: "this caller is not authorized to act for that user" };
  }
  if (subject.orgId !== actor.orgId) {
    log.warn(`[spaces-dispatch] ${actor.kind} actor may not act in another org`);
    return { status: 403, error: "this caller is not authorized to act in that organization" };
  }
  return undefined;
}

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
    // The ACTOR decides what the run may do.
    actor: input.actor,
    // The SUBJECT decides who it acts as. Taken from here and not from the
    // actor, so the two can never be silently conflated — refuseSubject has
    // already proved they agree.
    authenticatedUserId: input.subject.userId,
    headerOrgId: input.subject.orgId,
    ...(input.subject.workspaceId ? { headerWorkspaceId: input.subject.workspaceId } : {}),
    ...(input.browser ? { browser: input.browser } : {}),
    // Only when the caller asked, and only ever the proven subject.
    ...(input.resolveProvidersForSubject ? { resolveProvidersForUserId: input.subject.userId } : {}),
    ...(input.resolveSpacesAuth ? { resolveSpacesAuth: input.resolveSpacesAuth } : {}),
  };
}

export async function dispatchSpacesRun(input: SpacesDispatchInput): Promise<SpacesDispatchResult> {
  const caps = capabilitiesFor(input.actor);
  // Authorization before shape: who this run acts as is decided before anything
  // in the body is considered.
  const unauthorized = refuseSubject(input);
  if (unauthorized) return { ok: false, ...unauthorized };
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
  // Authorization before shape: who this run acts as is decided before anything
  // in the body is considered.
  const unauthorized = refuseSubject(input);
  if (unauthorized) return { ok: false, ...unauthorized };
  const refusal = refuseBody(input, caps);
  if (refusal) return { ok: false, ...refusal };

  const preparation = await prepareRun(runInput(input, caps, true));
  if (!preparation.ok) {
    return { ok: false, status: preparation.status, error: preparation.error };
  }
  return { ok: true, prepared: preparation.prepared };
}
