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

import { startRunInProcess, prepareRun, type PreparedRun } from "../../lib/start-run.js";
import { createLogger } from "../../logger.js";
import type { SpacesAuthContext } from "../../mcp/servers/xyne-spaces-client.js";
import type { SpacesActor } from "./identity.js";
import { rejectIdentityFields, stripIdentityFields, TRUST_BEARING_FIELDS } from "./schema.js";
import { MESSAGING_CHANNEL_KEYS } from "../messaging/plugin.js";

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
  /**
   * Values this actor may put in `eventType`. Empty means the field itself is
   * not granted, so nothing to constrain.
   *
   * A field-name grant is not enough here. eventType decides whether
   * isScheduledOrAutomationEvent skips the conversation-ownership check, and the
   * retry actor's value comes from a QUEUED ROW rather than a literal — the
   * run-recovery requeue copies it out of a stored dispatch payload. So the set
   * is not closed by reading call sites, and an allowlist is what turns an
   * unbounded stored string into one of a known few.
   */
  eventTypes: readonly string[];
  /**
   * Values this actor may put in `triggerSource`. Empty means the field is not
   * granted, which is the case for all but the two messaging surfaces.
   *
   * Same reasoning as eventTypes, and the same shape, but a narrower blast
   * radius than the field's reputation suggests. What it actually decides is the
   * stored AgentRun.triggerSource column: triggerSourceForEventType honours a
   * body value only if it is "slack" or a MessagingChannelKey, and anything else
   * falls through to the eventType-derived default. It is NOT forwarded to the
   * runtime, and it cannot reach "automation"/"scheduled" — the two values in
   * SYSTEM_TRIGGERS that let a non-owner read a run's task text. Those come from
   * eventType alone.
   *
   * So the allowlist protects attribution integrity (stats, fleet view,
   * diagnostics), not tool privilege. Worth keeping exact anyway: a Spaces run
   * stamped "slack" misleads whoever reads those surfaces.
   */
  triggerSources: readonly string[];
}

const RECORDING = "recordingRefs";
const SLACK = "slackDelivery";
const CHANNEL = "channelDelivery";
const AWAKENING = "awakening";
const SKILLS = "skills";
const CALLBACK = "callbackUrl";
const PROGRESS = "progressUrl";
const EVENT_TYPE = "eventType";
const AGENT_CONFIG = "agentConfig";
const PROVIDER_CONFIGS = "providerConfigs";
const TRIGGER_SOURCE = "triggerSource";
const DAILY_BRIEF_EVENT = "daily_brief";
// sessionToken has no constant because no actor is granted it. It still reaches
// GATED_BODY_FIELDS through the schema's list, so a body carrying one is refused.

/** Body fields gated on bodyTrust inside prepareRun. */
export const PRIVILEGED_BODY_FIELDS = [
  RECORDING, SLACK, CHANNEL, AWAKENING, SKILLS, CALLBACK, PROGRESS,
] as const;

/**
 * Everything the boundary will refuse unless the actor is granted it: the
 * bodyTrust fields above plus the trust-bearing ones from the schema.
 *
 * The two lists overlap on callbackUrl and progressUrl, so this is a union
 * rather than a concatenation. Deriving it from the schema's list means a field
 * added there starts being refused by default instead of quietly passing.
 */
export const GATED_BODY_FIELDS: readonly string[] = [
  ...new Set<string>([...PRIVILEGED_BODY_FIELDS, ...TRUST_BEARING_FIELDS]),
];

/** The run-start event types the Spaces surface produces. */
const MENTION_EVENTS = ["APP_MENTIONED", "USER_MENTIONED", "DIRECT_MESSAGE"] as const;
const AUTOMATION_EVENT = "automation";
const SCHEDULED_EVENT = "scheduled_job";
const ARTIFACT_APP_EVENT = "artifact_app";
/**
 * The one event value a SECOND service enforces on: the runtime reads it to put
 * the run on its read-only-job path (apps/xyne-claw/src/routes/run.ts). So it is
 * granted to exactly one actor, and that actor may claim nothing else.
 */
const PROACTIVITY_EVENT = "proactivity";
/**
 * Granted to one actor, like the proactivity value, but for the opposite reason:
 * the runtime does NOT branch on it (there is no `eventType === "awakening"` in
 * xyne-claw at all). Its role is exclusion — "awakening" is deliberately absent
 * from isSpacesSurfaceEvent (xyne-claw/src/routes/run.ts:2044), so an awakened
 * run skips the automatic Spaces default-tools injection that a mention or a
 * scheduled job receives. Letting another actor claim it, or this actor claim
 * something else, would silently move a run on or off that path.
 */
const AWAKENING_EVENT = "awakening";

export function capabilitiesFor(actor: SpacesActor): ActorCapabilities {
  switch (actor.kind) {
    // Unchanged from the S2S loopback this replaced; narrowing it is its own
    // change. agentConfig and providerConfigs are both resolved server-side by
    // the chat surfaces (there is no ...req.body spread) and both are needed.
    // eventType is NOT granted: neither surface sends one, so withholding it
    // stops a chat body ever claiming "automation" and the ownership skip.
    case "user":
      return {
        runShaping: true, bodyTrust: true, skipOwnershipBackstop: true,
        privilegedFields: [...PRIVILEGED_BODY_FIELDS, AGENT_CONFIG, PROVIDER_CONFIGS],
        eventTypes: [],
        triggerSources: [],
      };
    // A queued message was authorized once, when Spaces signed the event that
    // created it. Those permissions are NOT re-checked here, and were not over
    // the HTTP hop either — the skip preserves that, it does not justify it.
    //
    // Its eventType is replayed from the queued row, so the allowlist spans
    // every run-start event that can be queued: the mention events, an
    // automation that hit conversation contention, and scheduled_job, which
    // reaches this actor when run-recovery requeues a scheduled run.
    case "retry":
      return {
        runShaping: true, bodyTrust: true, skipOwnershipBackstop: true,
        privilegedFields: [RECORDING, CALLBACK, PROGRESS, EVENT_TYPE],
        eventTypes: [...MENTION_EVENTS, AUTOMATION_EVENT, SCHEDULED_EVENT],
        triggerSources: [],
      };
    // bodyTrust WITHOUT the ownership skip: that comes from eventType
    // "automation" in prepareRun, so an automation that stops setting it starts
    // being checked rather than riding on a body-field privilege.
    case "automation":
      return {
        runShaping: true, bodyTrust: true, skipOwnershipBackstop: false,
        privilegedFields: [CALLBACK, PROGRESS, EVENT_TYPE, AGENT_CONFIG, PROVIDER_CONFIGS],
        eventTypes: [AUTOMATION_EVENT],
        triggerSources: [],
      };
    // A follow-on run started from a completed run's result. The parent was
    // authorized and the /result token proves this is its completion, so the
    // skip is inherited from that rather than assumed.
    case "continuation":
      return {
        runShaping: true, bodyTrust: true, skipOwnershipBackstop: true,
        privilegedFields: [CALLBACK, PROGRESS, EVENT_TYPE],
        eventTypes: ["APP_MENTIONED"],
        triggerSources: [],
      };
    // A run an app issues for the user who is operating it. Its own kind rather
    // than "user" because of the event type: "artifact_app" is what makes the
    // runtime strip create-app and schedule-task, so an app cannot build another
    // app or arm a cron — and the chat surfaces must never be able to claim it.
    //
    // The ownership skip is what this call site already had (its flags defaulted
    // to it) and the route does its own app-ownership and reachable-agent checks
    // before getting here. Preserved, not independently justified.
    case "artifactApp":
      return {
        runShaping: true, bodyTrust: true, skipOwnershipBackstop: true,
        privilegedFields: [CALLBACK, PROGRESS, EVENT_TYPE, AGENT_CONFIG, PROVIDER_CONFIGS],
        eventTypes: [ARTIFACT_APP_EVENT],
        triggerSources: [],
      };
    // A mention on the signed Spaces webhook — the busiest run-start path.
    // Everything it is granted is something its payload already sends.
    //
    // The skip is behavioural equivalence, nothing more: this call site passed
    // no authenticated user at all, so the backstop's first conjunct was false
    // and the check never ran. Passing identity as an argument would switch it
    // on, which is a change this migration deliberately does not make.
    case "spacesMention":
      return {
        runShaping: true, bodyTrust: true, skipOwnershipBackstop: true,
        privilegedFields: [RECORDING, SKILLS, CALLBACK, PROGRESS, EVENT_TYPE, AGENT_CONFIG, PROVIDER_CONFIGS],
        eventTypes: [...MENTION_EVENTS],
        triggerSources: [],
      };
    // A flow-card click. NO eventType: none of these four call sites sends one,
    // and that absence is load-bearing — the runtime withholds ask-user-question
    // without it (see the TODO at the answer continuation). Granting one to make
    // the migration tidy would change what the agent can do.
    //
    // The skip is equivalence: these sites pass no org and, for three of them, no
    // authenticated user either, so the backstop never ran. Their real guard is
    // upstream — the route binds the card's target to the verified clicker before
    // any of them is reached.
    case "flowCard":
      return {
        runShaping: true, bodyTrust: true, skipOwnershipBackstop: true,
        privilegedFields: [CALLBACK, PROGRESS],
        eventTypes: [],
        triggerSources: [],
      };
    // Accepting an agent-call proposal — the one card path that sends an
    // eventType, and the only one whose run belongs to the clicker rather than
    // to a card-baked target.
    case "agentCall":
      return {
        runShaping: true, bodyTrust: true, skipOwnershipBackstop: true,
        privilegedFields: [CALLBACK, PROGRESS, EVENT_TYPE],
        eventTypes: ["APP_MENTIONED"],
        triggerSources: [],
      };
    // The scheduler firing a cron or one-shot job. Separate from "retry" even
    // though that arm also allows scheduled_job: retry's justification is a
    // queued message replayed from a stored row, this is a job row firing fresh,
    // and retry additionally carries recordingRefs which this never sends.
    //
    // The skip is equivalence — this call site already minted a run token for the
    // row's owner, so the backstop's outcome is unchanged.
    case "scheduledJob":
      return {
        runShaping: true, bodyTrust: true, skipOwnershipBackstop: true,
        privilegedFields: [CALLBACK, PROGRESS, EVENT_TYPE, AGENT_CONFIG, PROVIDER_CONFIGS],
        eventTypes: [SCHEDULED_EVENT],
        triggerSources: [],
      };
    // The scheduled daily brief. Narrower than every other headless actor here:
    // it sends no callbackUrl or progressUrl (it consumes the SSE stream itself),
    // no agentConfig and no providerConfigs — so eventType is the only gated
    // field it may carry, and "daily_brief" is the only value it may claim.
    //
    // That event type is load-bearing beyond this check: `mode: "daily_brief"`
    // suppresses per-user and project instruction injection in prepareRun
    // (start-run.ts:950), because a brief may execute on a SHARED agent and must
    // not inherit that agent's chat preferences.
    //
    // The skip is equivalence, not a new grant: the call site this replaces sent
    // an internal service assertion, so isInternalS2SCaller was true and
    // skipOwnershipBackstop defaulted to it (start-run.ts:668). Setting it false
    // would switch the backstop ON for the first time — "daily_brief" is absent
    // from isScheduledOrAutomationEvent, and the brief does pass a
    // conversationId, so all five of shouldRunOwnershipBackstop's conditions
    // would hold and scheduled briefs could start failing at dispatch.
    case "dailyBriefRun":
      return {
        runShaping: true, bodyTrust: true, skipOwnershipBackstop: true,
        privilegedFields: [EVENT_TYPE],
        eventTypes: [DAILY_BRIEF_EVENT],
        triggerSources: [],
      };
    // A harness run failing over to the server. The body is a replay of
    // run-stream's runRequestBody or agent-chat's forwardBody, so the grant is
    // exactly what those two actually carry: callbackUrl, progressUrl and
    // agentConfig. No eventType and no triggerSource — neither producer sets
    // one. No skills, recordingRefs or delivery fields either.
    //
    // providerConfigs is DELIBERATELY NOT granted, even though the stashed body
    // carries it: those are decrypted provider keys. The caller strips the field
    // (withoutProviderCredentials) and prepareRun re-resolves the keys from the
    // agent row at dispatch time, so a failover never replays credential
    // material. Selection still comes from the body, which prepareRun honours.
    case "harnessFallback":
      return {
        runShaping: true, bodyTrust: true, skipOwnershipBackstop: true,
        privilegedFields: [CALLBACK, PROGRESS, AGENT_CONFIG],
        eventTypes: [],
        triggerSources: [],
      };
    // A provider-capacity retry, firing once the model serves again. Its own
    // kind rather than "retry" despite both replaying a stored row: that actor
    // replays a queued Spaces MESSAGE and also carries recordingRefs and the
    // mention events, none of which this payload has ever held.
    //
    // eventType is narrowed to "automation" alone. The single producer writes
    // that literal, and only for a result-forwarding run — it is there because
    // claw's read-only tool gating keys on it, so dropping it would hand the
    // retry write tools the original never had. Pinned to one value because the
    // string arrives from a queued row: "scheduled_job" would reach the same
    // ownership skip through a payload this worker should not be able to claim.
    //
    // The skip is equivalence, not a new grant: the call site this replaces sent
    // an internal service assertion, so isInternalS2SCaller was true and
    // skipOwnershipBackstop defaulted to it. (isServiceTokenCaller was NOT the
    // reason — that flag means an org-issued API token, which this never used.)
    case "providerRetry":
      return {
        runShaping: true, bodyTrust: true, skipOwnershipBackstop: true,
        privilegedFields: [CALLBACK, PROGRESS, EVENT_TYPE],
        eventTypes: [AUTOMATION_EVENT],
        triggerSources: [],
      };
    // One agent triggering another via the spaces-trigger-agent MCP tool. The
    // narrowest actor here: a result callback and nothing else, no eventType.
    //
    // bodyTrust is load-bearing rather than incidental — the callback it sends
    // is an INTERNAL origin, which prepareRun only accepts from an S2S caller.
    //
    // This is the one arm whose ownership backstop needs no equivalence
    // argument: the call site sends neither conversationId nor
    // piSessionConversationId (deliberately — a conversation id would resume the
    // previous agent's session), so hasConversation is false and the check
    // cannot run either way. Left at false so that if a conversation id is ever
    // added, the backstop starts running instead of being silently skipped.
    case "agentTrigger":
      return {
        runShaping: true, bodyTrust: true, skipOwnershipBackstop: false,
        privilegedFields: [CALLBACK],
        eventTypes: [],
        triggerSources: [],
      };
    // An experiment epoch or checker run, started from a loop sequence in a
    // thread. Separate from the chat actors because its identity is replayed
    // from a row two persisted hops from the request (see the arm's doc), so it
    // should not be able to borrow a chat surface's wider grants.
    //
    // The skip is equivalence, measured rather than assumed: the call site sends
    // a service assertion, requireAnyService on the /internal mount sets
    // req.callerService from it, so isInternalS2SCaller was true and
    // skipOwnershipBackstop defaulted to it. The backstop did not run over HTTP
    // even though this payload DOES carry a conversationId.
    case "experimentRun":
      return {
        runShaping: true, bodyTrust: true, skipOwnershipBackstop: true,
        privilegedFields: [CALLBACK, PROGRESS, EVENT_TYPE],
        eventTypes: ["APP_MENTIONED"],
        triggerSources: [],
      };
    // A Xyne AI card continuing its task. Its own arm rather than flowCard,
    // which it otherwise matches on identity: it needs agentConfig and
    // providerConfigs, and adding those to flowCard would hand them to four
    // other card sites that send neither.
    //
    // Both config fields are resolved server-side from the agent row —
    // withAiScreenPresentationTools over the stored config with a freshly read
    // delegationTier, and resolveAgentProviderConfigs — so neither is a value a
    // caller can choose.
    //
    // NO eventType, matching the other card paths: the absence is what keeps
    // ask-user-question withheld in the runtime, so granting one to tidy the
    // migration would change what the agent can do.
    //
    // runShaping is load-bearing beyond the usual gates here: this is the only
    // caller that sends its own idempotencyKey, and prepareRun only honours a
    // body-supplied key for an internal run — otherwise it mints a random one
    // and the card's replay protection silently disappears.
    //
    // The skip is equivalence: the call site sends a service assertion, so
    // isInternalS2SCaller was true and skipOwnershipBackstop defaulted to it.
    // That matters here because the payload DOES carry a conversationId.
    case "aiCardContinuation":
      return {
        runShaping: true, bodyTrust: true, skipOwnershipBackstop: true,
        privilegedFields: [CALLBACK, PROGRESS, AGENT_CONFIG, PROVIDER_CONFIGS],
        eventTypes: [],
        triggerSources: [],
      };
    // An unprompted proactivity draft, running as the agent's own bot. The only
    // actor granted the "proactivity" event value, and the only one granted
    // skills besides spacesMention.
    //
    // Both of those grants are load-bearing rather than conveniences:
    //   eventType — the RUNTIME reads it to force the read-only-job path, so a
    //     dropped value would hand an unprompted run write tools. It is also why
    //     no other actor may claim the value, and why this actor may claim no
    //     other: a mention must not be able to pose as proactivity, nor this as
    //     a mention.
    //   skills — prepareRun only accepts body skills from an S2S caller, so
    //     without bodyTrust the proactivity skill is silently dropped and the
    //     run proceeds with no instructions about how to behave.
    //
    // No callbackUrl and no progressUrl: this path sends neither. The draft goes
    // back via the SessionContext's resultForwardUrl, and an unprompted run
    // shows nothing in the thread until it posts.
    //
    // The skip is equivalence: the call site sends a service assertion, so
    // isInternalS2SCaller was true and skipOwnershipBackstop defaulted to it,
    // even though a conversationId is sent.
    case "proactivityDraft":
      return {
        runShaping: true, bodyTrust: true, skipOwnershipBackstop: true,
        privilegedFields: [SKILLS, EVENT_TYPE, AGENT_CONFIG, PROVIDER_CONFIGS],
        eventTypes: [PROACTIVITY_EVENT],
        triggerSources: [],
      };
    // An awakened heartbeat or reflex run. The broadest actor here after "user",
    // and the only one that may send `awakening` — which is the point of the
    // arm, because that field is a CAPABILITY GRANT, not a description. From its
    // presence alone, prepareRun:
    //
    //   - writes the run's SessionContext BEFORE dispatch (start-run.ts:1340)
    //     with isAutomation true and triggerSource taken from awakening.kind,
    //     which is what makes routes/mcp.ts serve app-mode Spaces tools; and
    //   - injects apps-send-message into the agent's direct tools
    //     (start-run.ts:1391 → awakening/send-tool.ts:18), overriding the
    //     agent's own allowlist.
    //
    // That second one is the tool proactivity hard-denies as "the one write that
    // matters" (agent-proactivity/tool-policy.ts:24), so the two actors sit at
    // opposite ends: proactivityDraft is read-only by construction, this one is
    // granted the bot's voice. Neither may claim the other's event value.
    //
    // Write authority is real here (observe / reply / act) but never body-chosen:
    // the dispatcher folds the agent row's policy into agentConfig.toolPermissions
    // via buildWritePermissions, and nothing reads the body's writePolicy.
    //
    // All three flags are load-bearing, not conventional:
    //   bodyTrust  — gates the awakening block itself (start-run.ts:1324), so
    //                without it there is no pre-dispatch context, no send tool
    //                and no skills: the run comes up unable to speak at all.
    //   runShaping — the dispatcher sends its own idempotencyKey, honoured only
    //                for an internal run.
    //   skip       — equivalence with the S2S call this replaces, and it decides
    //                the outcome because a conversationId IS sent.
    case "awakeningRun":
      return {
        runShaping: true, bodyTrust: true, skipOwnershipBackstop: true,
        privilegedFields: [AWAKENING, SKILLS, CALLBACK, PROGRESS, EVENT_TYPE, AGENT_CONFIG, PROVIDER_CONFIGS],
        eventTypes: [AWAKENING_EVENT],
        triggerSources: [],
      };
    // A Slack mention or DM. One of the two actors granted triggerSource, and the
    // only one allowed the value "slack".
    //
    // The delivery blocks stay separate on purpose: this gets slackDelivery and
    // NOT channelDelivery, and channelRun below is the mirror. Granting
    // triggerSource does not grant either — those are still gated by name, so
    // neither surface can deliver through the other's transport.
    case "slackMention":
      return {
        runShaping: true, bodyTrust: true, skipOwnershipBackstop: true,
        privilegedFields: [SLACK, TRIGGER_SOURCE, EVENT_TYPE, PROGRESS, AGENT_CONFIG, PROVIDER_CONFIGS],
        eventTypes: ["APP_MENTIONED", "DIRECT_MESSAGE"],
        triggerSources: ["slack"],
      };
    // A messaging-channel run (WhatsApp today). Its triggerSource is the channel
    // key, typed at the call site as MessagingChannelKey, so the allowlist is
    // exactly that union — and `isMessagingChannelKey` in the run layer accepts
    // the same two values, which is what keeps the stored column in step.
    case "channelRun":
      return {
        runShaping: true, bodyTrust: true, skipOwnershipBackstop: true,
        privilegedFields: [CHANNEL, TRIGGER_SOURCE, EVENT_TYPE, PROGRESS, AGENT_CONFIG, PROVIDER_CONFIGS],
        eventTypes: ["APP_MENTIONED", "DIRECT_MESSAGE"],
        triggerSources: [...MESSAGING_CHANNEL_KEYS],
      };
  }
}

export interface SpacesDispatchInput {
  actor: SpacesActor;
  body: Record<string, unknown>;
  resolveSpacesAuth?: ((userId: string) => Promise<SpacesAuthContext | undefined>) | undefined;
}

export type SpacesDispatchResult =
  /** `queued`/`queuePosition` are forwarded from the run layer rather than
   *  dropped: the Spaces webhook reports both back to the caller, so swallowing
   *  them here would silently change what a busy conversation answers. */
  | { ok: true; sessionId: string; queued?: boolean; queuePosition?: number }
  | { ok: false; status: number; error: string };

/**
 * The four body checks, in order, shared by both entry points below so the JSON
 * and streaming paths can never drift. Returns a refusal, or undefined to pass.
 */
function refuseBody(input: SpacesDispatchInput): { status: number; error: string } | undefined {
  const rejected = rejectIdentityFields(input.body);
  if (!rejected.ok) {
    log.warn(`[spaces-dispatch] refused dispatch body carrying identity fields: ${rejected.offending.join(", ")}`);
    return { status: rejected.status, error: rejected.error };
  }

  const caps = capabilitiesFor(input.actor);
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

  // A granted field is not a blank cheque on its value. eventType is the one
  // gated field whose VALUE carries privilege — "automation" and "scheduled_job"
  // make prepareRun skip the conversation-ownership check — and the retry
  // actor's arrives from a stored row, so the value is checked too.
  // Compared as a string, never coerced into one: String(["automation"]) is
  // "automation", so coercing would accept a value that prepareRun's own strict
  // comparisons would then read differently.
  const eventType = input.body[EVENT_TYPE];
  if (eventType !== undefined && (typeof eventType !== "string" || !caps.eventTypes.includes(eventType))) {
    log.warn(`[spaces-dispatch] ${input.actor.kind} actor sent eventType it is not granted: ${String(eventType)}`);
    return {
      status: 400,
      error: `eventType "${String(eventType)}" is not accepted for a ${input.actor.kind} run`,
    };
  }

  // triggerSource is checked by value for the same reason, and compared as a
  // string rather than coerced for the same reason too. Note this runs AFTER the
  // field-name check above, so an actor with an empty allowlist has already been
  // refused — this narrows the two surfaces that are granted the field.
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

/** Build the StartRunInput both entry points hand to the run layer. */
function runInput(input: SpacesDispatchInput, caps: ActorCapabilities, wantsSse: boolean) {
  return {
    body: stripIdentityFields(input.body),
    isInternalRun: caps.runShaping,
    isInternalS2SCaller: caps.bodyTrust,
    skipOwnershipBackstop: caps.skipOwnershipBackstop,
    wantsSse,
    authenticatedUserId: input.actor.userId,
    headerOrgId: input.actor.orgId,
    ...(input.resolveSpacesAuth ? { resolveSpacesAuth: input.resolveSpacesAuth } : {}),
  };
}

export async function dispatchSpacesRun(input: SpacesDispatchInput): Promise<SpacesDispatchResult> {
  const refusal = refuseBody(input);
  if (refusal) return { ok: false, ...refusal };
  const caps = capabilitiesFor(input.actor);

  const started = await startRunInProcess(runInput(input, caps, false), {});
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

export type SpacesPrepareResult =
  | { ok: true; prepared: PreparedRun }
  | { ok: false; status: number; error: string };

/**
 * The streaming sibling of dispatchSpacesRun, for the callers that consume
 * claw's SSE instead of a JSON reply.
 *
 * It runs the SAME four body checks and the SAME capability derivation — they
 * are shared functions, not copies, so the two paths cannot drift. The only
 * difference is where it stops: this returns the PREPARED run so the caller can
 * open the stream itself, exactly as routes/run.ts's own SSE branch does
 * ("identity, agent resolution, forwardBody assembly is prepareRun's").
 *
 * The caller owns what follows, and that is deliberate: opening the stream,
 * tearing it down on disconnect, and persisting its own run row. Note
 * persistRunStart is a NO-OP for a body carrying __persistedByCaller — it gates
 * both the user ChatMessage and the AgentRun insert on it — which is why the two
 * callers wired to this have nothing to replicate.
 */
export async function prepareSpacesRun(input: SpacesDispatchInput): Promise<SpacesPrepareResult> {
  const refusal = refuseBody(input);
  if (refusal) return { ok: false, ...refusal };
  const caps = capabilitiesFor(input.actor);

  const preparation = await prepareRun(runInput(input, caps, true), {});
  if (!preparation.ok) {
    return { ok: false, status: preparation.status, error: preparation.error };
  }
  return { ok: true, prepared: preparation.prepared };
}
