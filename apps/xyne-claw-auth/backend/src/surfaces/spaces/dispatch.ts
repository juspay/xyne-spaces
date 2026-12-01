/**
 *
 * Human explanation of this file :
 *
 * Starting a run on behalf of a Spaces user. This is the single door the
 * Spaces surface goes through, so the checks below happen once rather than
 * being repeated in every route.
 *
 * dispatchSpacesRun does three things, in order, and the order matters :
 *
 *   1. authorize  -> may this user invoke this agent at all?
 *   2. reject     -> is the body trying to carry identity? (it must not)
 *   3. dispatch   -> hand off to the shared run layer, in-process
 *
 * The important design point : identity is passed as an ARGUMENT
 * (authenticatedUserId / headerOrgId), not left in the body for the run layer
 * to find. Before this module the surfaces called our own HTTP endpoint and
 * identity travelled in the JSON, which meant the receiving side had to trust
 * what the caller said about itself. Now the caller proves it.
 *
 * "In-process" means a direct function call, not an HTTP request to ourselves.
 * The old loopback cost a real socket, re-ran the whole middleware stack, and
 * re-derived identity from the request — which is exactly what we wanted to
 * stop doing.
 *
 */

import { isAgentInvocableBy } from "xyne-claw-shared";
import { startRunInProcess } from "../../lib/start-run.js";
import { createLogger } from "../../logger.js";
import type { SpacesAuthContext } from "../../mcp/servers/xyne-spaces-client.js";
import type { SpacesActor } from "./identity.js";
import { rejectIdentityFields, stripIdentityFields } from "./schema.js";

const log = createLogger("spaces-dispatch");

/** Derived from the actor, never passed in by a caller. `bodyTrust` is a single
 *  switch over several body privileges, so `privilegedFields` narrows it at the
 *  dispatch boundary — that is where the real grant is enforced. */
export interface ActorCapabilities {
  runShaping: boolean;
  bodyTrust: boolean;
  /** Independent of bodyTrust: needing an internal callback URL is not a
   *  reason to stop validating conversation access. */
  skipOwnershipBackstop: boolean;
  privilegedFields: readonly string[];
}

const RECORDING = "recordingRefs";
const SLACK = "slackDelivery";
const CHANNEL = "channelDelivery";
const AWAKENING = "awakening";
const SKILLS = "skills";
const CALLBACK = "callbackUrl";
const PROGRESS = "progressUrl";

/** Body fields gated on bodyTrust inside prepareRun. */
export const PRIVILEGED_BODY_FIELDS = [
  RECORDING, SLACK, CHANNEL, AWAKENING, SKILLS, CALLBACK, PROGRESS,
] as const;

export function capabilitiesFor(actor: SpacesActor): ActorCapabilities {
  switch (actor.kind) {
    // Unchanged from the S2S loopback this replaced; narrowing it is its own change.
    case "user":
      return { runShaping: true, bodyTrust: true, skipOwnershipBackstop: true, privilegedFields: PRIVILEGED_BODY_FIELDS };
    // A queued message was authorized once, when Spaces signed the event that
    // created it. Those permissions are NOT re-checked here, and were not over
    // the HTTP hop either — the skip preserves that, it does not justify it.
    case "retry":
      return { runShaping: true, bodyTrust: true, skipOwnershipBackstop: true, privilegedFields: [RECORDING, CALLBACK, PROGRESS] };
    // bodyTrust WITHOUT the ownership skip: that comes from eventType
    // "automation" in prepareRun, so an automation that stops setting it starts
    // being checked rather than riding on a body-field privilege.
    case "automation":
      return { runShaping: true, bodyTrust: true, skipOwnershipBackstop: false, privilegedFields: [CALLBACK, PROGRESS] };
    // A follow-on run started from a completed run's result. The parent was
    // authorized and the /result token proves this is its completion, so the
    // skip is inherited from that rather than assumed.
    case "continuation":
      return { runShaping: true, bodyTrust: true, skipOwnershipBackstop: true, privilegedFields: [CALLBACK, PROGRESS] };
  }
}

export interface SpacesDispatchInput {
  actor: SpacesActor;
  agent: { slug: string; config: unknown };
  conversationId: string;
  body: Record<string, unknown>;
  resolveSpacesAuth?: ((userId: string) => Promise<SpacesAuthContext | undefined>) | undefined;
}

export type SpacesDispatchResult =
  | { ok: true; sessionId: string }
  | { ok: false; status: number; error: string };

export function authorizeSpacesRun(input: {
  actor: SpacesActor;
  agent: { slug: string; config: unknown };
}): { ok: true } | { ok: false; status: number; error: string } {
  if (!isAgentInvocableBy(input.agent.config as Record<string, unknown> | null, input.actor.userId)) {
    log.warn(`[spaces-dispatch] invocation denied (not whitelisted) slug=${input.agent.slug} userId=${input.actor.userId}`);
    return {
      ok: false,
      status: 403,
      error: `agent "${input.agent.slug}" is restricted — you don't have access to it`,
    };
  }
  return { ok: true };
}

export async function dispatchSpacesRun(input: SpacesDispatchInput): Promise<SpacesDispatchResult> {
  const authorized = authorizeSpacesRun({ actor: input.actor, agent: input.agent });
  if (!authorized.ok) return authorized;

  const rejected = rejectIdentityFields(input.body);
  if (!rejected.ok) {
    log.warn(`[spaces-dispatch] refused dispatch body carrying identity fields: ${rejected.offending.join(", ")}`);
    return { ok: false, status: rejected.status, error: rejected.error };
  }

  const caps = capabilitiesFor(input.actor);
  const overreach = PRIVILEGED_BODY_FIELDS.filter(
    (f) => input.body[f] !== undefined && !caps.privilegedFields.includes(f),
  );
  if (overreach.length > 0) {
    log.warn(`[spaces-dispatch] ${input.actor.kind} actor sent privileged fields it is not granted: ${overreach.join(", ")}`);
    return {
      ok: false,
      status: 400,
      error: `these fields are not accepted for a ${input.actor.kind} run: ${overreach.join(", ")}`,
    };
  }

  const started = await startRunInProcess(
    {
      body: stripIdentityFields(input.body),
      isInternalRun: caps.runShaping,
      isInternalS2SCaller: caps.bodyTrust,
      skipOwnershipBackstop: caps.skipOwnershipBackstop,
      wantsSse: false,
      authenticatedUserId: input.actor.userId,
      headerOrgId: input.actor.orgId,
      ...(input.resolveSpacesAuth ? { resolveSpacesAuth: input.resolveSpacesAuth } : {}),
    },
    {},
  );
  if (!started.ok) {
    return { ok: false, status: started.status, error: started.error };
  }
  return { ok: true, sessionId: started.sessionId };
}
