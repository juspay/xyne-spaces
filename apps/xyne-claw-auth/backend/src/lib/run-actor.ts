/**
 * Who started a run, and what that lets the run do.
 *
 * Every run now carries an ACTOR: the kind of caller behind it, plus the user
 * and org it acts for. What a run may put in its body is derived from that
 * actor here, inside the run layer — capabilities are never passed in, so there
 * is nothing for a caller to forge or elevate.
 *
 * Two rules hold this together:
 *
 *   1. An actor cannot be asked for, only earned. This module exports no way to
 *      construct one; `seal` is private. Actors come from resolvers that verify
 *      evidence themselves (a signed Spaces event, a signed card click, the
 *      AgentRun row of the run that just finished, signed provenance on a
 *      stored record). A caller hands over raw request material, never a claim
 *      about itself.
 *
 *   2. An actor cannot be copied. `VERIFIED` holds the exact objects this
 *      module created. Anything deserialised from a request body, from Redis or
 *      from a stored payload is a different object and fails `isVerifiedActor`,
 *      as does a spread, a structuredClone, or a `as VerifiedActor` assertion.
 *      Membership is identity, not shape.
 *
 * Absent or unverified actor => LEAST_PRIVILEGE. Never an error that a caller
 * can turn into elevation by omission.
 */

import { MESSAGING_CHANNEL_KEYS } from "../surfaces/messaging/plugin.js";
import { prisma } from "../db.js";
import { agentRunRepository } from "../repositories/agentRunRepository.js";
import { findAgentInstall } from "./spaces-agent-client.js";
import { FLOW_ACTION_PURPOSE, verifySpacesEvent, type SpacesEvent } from "./spaces-delegation.js";
import { claimEventJti } from "./spaces-event-replay.js";
import { resolveClawUserIdForSpacesIdentity } from "./users-jit.js";

// ── the caller kinds ──────────────────────────────────────────────────────────

/**
 * Plain data describing a caller. Safe to construct anywhere — constructing one
 * grants nothing, because only a sealed actor passes `isVerifiedActor`.
 */
export type SpacesActor =
  | { kind: "user"; userId: string; orgId: string }
  | { kind: "retry"; userId: string; orgId: string; conversationId: string; agentSlug: string }
  | { kind: "automation"; userId: string; orgId: string; agentSlug: string }
  | { kind: "continuation"; userId: string; orgId: string; agentSlug: string; parentSessionId: string }
  | { kind: "goalRefire"; userId: string; orgId: string; agentSlug: string; parentSessionId: string }
  | { kind: "chainHandoff"; userId: string; orgId: string; agentSlug: string; parentSessionId: string }
  | { kind: "queueDrain"; userId: string; orgId: string; agentSlug: string; eventType: string }
  | { kind: "queueReplay"; userId: string; orgId: string; agentSlug: string; eventType: string }
  | { kind: "spacesChat"; userId: string; orgId: string; agentSlug: string }
  | { kind: "artifactApp"; userId: string; orgId: string; agentSlug: string }
  | { kind: "spacesMention"; userId: string; orgId: string; agentSlug: string; verifiedSenderId: string }
  | { kind: "flowCard"; userId: string; orgId?: string; agentSlug: string | undefined }
  | { kind: "agentCall"; userId: string; orgId?: string; agentSlug: string }
  | { kind: "dailyBriefRun"; userId: string; orgId?: string; agentSlug: string }
  | { kind: "harnessFallback"; userId: string; orgId: string; agentSlug: string }
  | { kind: "providerRetry"; userId: string; orgId?: string; agentSlug: string }
  | { kind: "agentTrigger"; userId: string; orgId?: string; agentSlug: string }
  | { kind: "experimentRun"; userId: string; orgId?: string; agentSlug: string }
  | { kind: "aiCardContinuation"; userId: string; orgId?: string; agentSlug: string }
  | { kind: "proactivityDraft"; userId: string; orgId?: string; agentSlug: string }
  | { kind: "slackMention"; userId: string; orgId?: string; agentSlug: string }
  | { kind: "channelRun"; userId: string; orgId?: string; agentSlug: string };

export type SpacesActorKind = SpacesActor["kind"];

declare const VERIFIED_BRAND: unique symbol;

/**
 * An actor this module sealed. The brand stops a plain object being passed
 * where one is wanted at compile time; `VERIFIED` is what actually enforces it
 * at runtime. Neither is relied on alone.
 */
export type VerifiedActor = SpacesActor & { readonly [VERIFIED_BRAND]: true };

export type SpacesActorResult =
  | { ok: true; actor: VerifiedActor }
  | { ok: false; status: number; error: string };

// ── the seal ──────────────────────────────────────────────────────────────────

/**
 * The exact objects this module created. A WeakSet so sealed actors are
 * collected with their run; membership is object identity, which is what makes
 * a lookalike useless.
 */
const VERIFIED = new WeakSet<object>();

/**
 * PRIVATE — never exported. Resolvers below call this only after verifying
 * evidence. Exporting it would make it a privilege-granting function, which is
 * the thing this design exists to remove.
 */
function seal(actor: SpacesActor): VerifiedActor {
  const frozen = Object.freeze({ ...actor }) as VerifiedActor;
  VERIFIED.add(frozen);
  return frozen;
}

/** Runtime check. Callers must not infer verification from a TypeScript type. */
export function isVerifiedActor(value: unknown): value is VerifiedActor {
  return typeof value === "object" && value !== null && VERIFIED.has(value);
}

// ── what a caller may send ────────────────────────────────────────────────────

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

const MENTION_EVENTS = ["APP_MENTIONED", "USER_MENTIONED", "DIRECT_MESSAGE"] as const;
const AUTOMATION_EVENT = "automation";
const SCHEDULED_EVENT = "scheduled_job";

/**
 * Event types a conversation-mode queue drain may replay.
 *
 * Every value here has verified production provenance — a writer that can put it
 * on the queue WITHOUT a stored dispatchPayload, which is what routes a record
 * to the rebuilding drain rather than the verbatim one:
 *
 *   APP_MENTIONED / DIRECT_MESSAGE  the mention gate (lib/conversation-gate.ts),
 *                                   the result-handler requeue, the agent-call card
 *   automation                      the automation webhook's own queue
 *   scheduled_job                   a scheduled run's lock-contention requeue:
 *                                   queue/scheduled-jobs-worker.ts registers
 *                                   recovery with the same payload it dispatched
 *   USER_MENTIONED                  a TWIN drain's lock-contention requeue: the
 *                                   stored-payload drain registers recovery too,
 *                                   and the requeue keeps neither twinUserScopeId
 *                                   nor responseMode, so it lands here
 *
 * The last two are transitive through run-recovery-worker and are the reason this
 * is an allowlist rather than a literal: the requeue copies eventType out of a
 * stored payload, so the value is an unbounded string by the time it arrives.
 */
const QUEUE_DRAIN_EVENTS = [...MENTION_EVENTS, AUTOMATION_EVENT, SCHEDULED_EVENT] as const;
const ARTIFACT_APP_EVENT = "artifact_app";
const PROACTIVITY_EVENT = "proactivity";

/** Body fields that change what the server does, not merely what it says. */
export const PRIVILEGED_BODY_FIELDS = [
  RECORDING,
  SLACK,
  CHANNEL,
  AWAKENING,
  SKILLS,
  CALLBACK,
  PROGRESS,
] as const;

export interface ActorCapabilities {
  runShaping: boolean;
  bodyTrust: boolean;
  /** Independent of bodyTrust: needing an internal callback URL is not a
   *  reason to stop validating conversation access. */
  skipOwnershipBackstop: boolean;
  privilegedFields: readonly string[];
  /**
   * Values this actor may put in `eventType`. Empty means the field itself is
   * not granted, so there is nothing to constrain.
   *
   * A field-name grant is not enough here. eventType decides whether
   * isScheduledOrAutomationEvent skips the conversation-ownership check, and a
   * replayed run's value comes from a STORED RECORD rather than a literal. The
   * set is not closed by reading call sites, so an allowlist is what turns an
   * unbounded stored string into one of a known few.
   */
  eventTypes: readonly string[];
  /**
   * Values this actor may put in `triggerSource`. Empty means the field is not
   * granted, which is the case for all but the two messaging surfaces.
   *
   * What this decides is the stored AgentRun.triggerSource column, which drives
   * attribution (stats, fleet view, diagnostics) rather than tool privilege —
   * it is not forwarded to the runtime and cannot reach the values that let a
   * non-owner read a run's task text. Worth keeping exact anyway: a Spaces run
   * stamped "slack" misleads whoever reads those surfaces.
   */
  triggerSources: readonly string[];
}

/**
 * What an unverified or absent actor gets. Deliberately the floor: the
 * ownership backstop stays ON and no privileged field is granted, so a failure
 * to verify can never be an elevation.
 */
export const LEAST_PRIVILEGE: ActorCapabilities = Object.freeze({
  runShaping: false,
  bodyTrust: false,
  skipOwnershipBackstop: false,
  privilegedFields: Object.freeze([]) as readonly string[],
  eventTypes: Object.freeze([]) as readonly string[],
  triggerSources: Object.freeze([]) as readonly string[],
});

/**
 * Capabilities for a VERIFIED actor.
 *
 * Takes `unknown` on purpose: the parameter type must not be the thing that
 * decides, or a cast at a call site would be enough to elevate. Anything that
 * is not sealed gets the floor.
 */
export function capabilitiesFor(value: unknown): ActorCapabilities {
  if (!isVerifiedActor(value)) return LEAST_PRIVILEGE;
  return capabilitiesForKind(value.kind);
}

/**
 * The policy itself: what each KIND of caller may do.
 *
 * Separated from `capabilitiesFor` so the table can be read and tested on its
 * own. Exporting it grants nothing — it returns a description of permissions,
 * not permission. The run layer never calls this; it calls `capabilitiesFor`,
 * which will not reach here without a sealed actor.
 */
export function capabilitiesForKind(kind: SpacesActorKind): ActorCapabilities {
  switch (kind) {
    /**
     * A caller that presented a CREDENTIAL — the cookie/delegation/token door
     * (POST /claw/api/v2/runs). Identity comes from the credential, never the
     * body, so this actor's subject is the authenticated user itself.
     *
     * Grants NOTHING. The architecture review's enforcement list requires that
     * door to reject eventType, triggerSource, providerConfigs, agentConfig and
     * every identity field outright, so the honest grant is the empty one: a
     * credential proves WHO you are, not that you may shape the run.
     *
     * It used to spread `...PRIVILEGED_BODY_FIELDS, AGENT_CONFIG,
     * PROVIDER_CONFIGS`, which permitted exactly what that list forbids —
     * including `awakening`, whose mere presence makes prepareRun write an
     * automation SessionContext. Narrowing was safe in one step because the kind
     * had no minter at the time, so nothing could hold it. Widen only for a
     * caller that proves it needs a specific field.
     */
    case "user":
      return {
        runShaping: false,
        bodyTrust: false,
        skipOwnershipBackstop: false,
        privilegedFields: [],
        eventTypes: [],
        triggerSources: [],
      };
    case "retry":
      return {
        runShaping: true,
        bodyTrust: true,
        skipOwnershipBackstop: true,
        privilegedFields: [RECORDING, CALLBACK, PROGRESS, EVENT_TYPE],
        eventTypes: [...MENTION_EVENTS, AUTOMATION_EVENT, SCHEDULED_EVENT],
        triggerSources: [],
      };
    // bodyTrust WITHOUT the ownership skip: that comes from eventType.
    case "automation":
      return {
        runShaping: true,
        bodyTrust: true,
        skipOwnershipBackstop: false,
        privilegedFields: [CALLBACK, PROGRESS, EVENT_TYPE, AGENT_CONFIG, PROVIDER_CONFIGS],
        eventTypes: [AUTOMATION_EVENT],
        triggerSources: [],
      };
    case "continuation":
      return {
        runShaping: true,
        bodyTrust: true,
        skipOwnershipBackstop: true,
        privilegedFields: [CALLBACK, PROGRESS, EVENT_TYPE],
        eventTypes: ["APP_MENTIONED"],
        triggerSources: [],
      };
    /**
     * A /goal turn N, replayed from the ActiveGoal row.
     *
     * Identical to continuation except for eventTypes, which is the single
     * reason this kind exists: a goal may have started from any of the three
     * mention events, and continuation allows only APP_MENTIONED. Widening
     * continuation instead would hand every result-callback continuation the
     * same latitude.
     *
     * No PROVIDER_CONFIGS, deliberately: credentials are re-resolved per turn
     * and must never travel in a replayed body.
     */
    case "goalRefire":
      return {
        runShaping: true,
        bodyTrust: true,
        skipOwnershipBackstop: true,
        privilegedFields: [CALLBACK, PROGRESS, EVENT_TYPE],
        eventTypes: [...MENTION_EVENTS],
        triggerSources: [],
      };
    /**
     * The next agent in a chain workflow, handed off when the previous one
     * finished (routes/webhook.ts, selectNextWorkflowEdge).
     *
     * Separate from `agentTrigger` — which the failure chain also holds —
     * because the two need different things and one grant would have to be the
     * union. A handoff runs in the SAME thread as a thread mention, so it needs
     * EVENT_TYPE (the runtime gates the spaces subagent and the presentation
     * catalog on APP_MENTIONED) and PROGRESS (without it progressTargetOf
     * yields nothing and the handed-off agent reports no live progress). The
     * failure chain sends neither, so widening agentTrigger would hand it an
     * event type it never uses.
     *
     * skipOwnershipBackstop stays FALSE. Unlike the failure chain a handoff DOES
     * send a conversationId, so the backstop genuinely runs for it today; this
     * kind exists to carry two body fields, not to buy an exemption from it.
     */
    case "chainHandoff":
      return {
        runShaping: true,
        bodyTrust: true,
        skipOwnershipBackstop: false,
        privilegedFields: [CALLBACK, PROGRESS, EVENT_TYPE],
        eventTypes: ["APP_MENTIONED"],
        triggerSources: [],
      };
    /**
     * A conversation-mode queue drain, replayed from a QueuedMessage record
     * (surfaces/spaces/mention-dispatch.ts redispatchQueuedMessage).
     *
     * RECORDING is granted because a /record-skill run keeps its refs across the
     * queue hop — dropping them re-binds nothing in Redis for the new sessionId
     * and analyze-skill-recording 404s mid-conversation. No AGENT_CONFIG and no
     * PROVIDER_CONFIGS: the record carries neither, and the run layer resolves
     * both itself.
     *
     * skipOwnershipBackstop is FALSE, which is STRICTER than this path's history:
     * the drain passed no actor at all, and lib/start-run.ts only runs the
     * backstop when there IS a verified actor. Attaching one turns the check on
     * for every drain whose eventType is not automation/scheduled_job. That is a
     * deliberate change — an implicit exemption is not a grant anyone decided to
     * give.
     */
    case "queueDrain":
      return {
        runShaping: true,
        bodyTrust: true,
        skipOwnershipBackstop: false,
        // The REBUILDING drain constructs a thin body server-side, so it needs
        // nothing beyond the two callback URLs, its event type, and the
        // recording refs it carries from the record's own column. The verbatim
        // drain is a separate kind with a separate grant, below.
        privilegedFields: [CALLBACK, PROGRESS, EVENT_TYPE, RECORDING],
        eventTypes: [...QUEUE_DRAIN_EVENTS],
        triggerSources: [],
      };
    case "queueReplay":
      return {
        runShaping: true,
        bodyTrust: true,
        // Stricter than the live channel dispatch (`channelRun`), which skips
        // it. A replayed record gets the backstop; for a messaging-channel
        // conversation Spaces does not know the id, so the verdict is "unknown"
        // and it passes, which is the same outcome by a safer route.
        skipOwnershipBackstop: false,
        // The union of what the TWO stored-blob writers build, and nothing
        // else. AGENT_CONFIG: the messaging writer stores a channel-specific
        // transform (channelAgentConfig), not the raw agent row, so the run
        // layer cannot rebuild it. CHANNEL: the reply's delivery target, set
        // server-side from the account row.
        //
        // PROVIDER_CONFIGS is deliberately absent, and that is load-bearing: a
        // stored blob may no longer carry decrypted credentials at all
        // (lib/queued-run-payload.ts drops them), so a record that still does
        // is refused rather than replayed.
        privilegedFields: [CALLBACK, PROGRESS, EVENT_TYPE, RECORDING, AGENT_CONFIG, CHANNEL, TRIGGER_SOURCE],
        eventTypes: [...QUEUE_DRAIN_EVENTS],
        // Bounded to the messaging channels, and NOT "slack". triggerSource is
        // the enabling condition for its own delivery target, not a privilege:
        // start-run.ts:1598 forwards `channelDelivery` only when the trigger
        // source is a messaging key, so without it a drained channel reply goes
        // nowhere. "slack" is excluded because it would instead enable
        // `slackDelivery` (start-run.ts:1597) — a different surface's delivery
        // target, which no queue record has provenance for. The automation and
        // scheduled sources are unreachable from here by construction:
        // triggerSourceForEventType only honours a REQUESTED value when it is
        // "slack" or a messaging key, deriving the rest from eventType.
        triggerSources: [...MESSAGING_CHANNEL_KEYS],
      };
    case "spacesChat":
      return {
        // The caller supplies a message; claw-auth builds the whole dispatch
        // body itself, including the session id it pre-minted and already
        // persisted as an AgentRun row, so the run layer must honour it.
        runShaping: true,
        bodyTrust: true,
        // The chat surfaces get the conversation-ownership backstop. This is one
        // of T-01's stated requirements — "conversation must be owned by, or
        // shared with, the caller; fail closed" — and both routes already run
        // their own ACL, so this is a second, independent check rather than the
        // only one.
        skipOwnershipBackstop: false,
        // Exactly what the two server-built bodies carry and nothing else,
        // measured from agent-chat.ts:1987 and run-stream.ts:1584. Neither sends
        // eventType, triggerSource, sessionToken, skills, recordingRefs,
        // slackDelivery, channelDelivery or awakening, so none is granted.
        privilegedFields: [CALLBACK, PROGRESS, PROVIDER_CONFIGS, AGENT_CONFIG],
        eventTypes: [],
        triggerSources: [],
      };
    case "artifactApp":
      return {
        runShaping: true,
        bodyTrust: true,
        skipOwnershipBackstop: true,
        privilegedFields: [CALLBACK, PROGRESS, EVENT_TYPE, AGENT_CONFIG, PROVIDER_CONFIGS],
        eventTypes: [ARTIFACT_APP_EVENT],
        triggerSources: [],
      };
    case "spacesMention":
      return {
        runShaping: true,
        bodyTrust: true,
        skipOwnershipBackstop: true,
        privilegedFields: [RECORDING, SKILLS, CALLBACK, PROGRESS, EVENT_TYPE, AGENT_CONFIG, PROVIDER_CONFIGS],
        eventTypes: [...MENTION_EVENTS],
        triggerSources: [],
      };
    case "flowCard":
      return {
        runShaping: true,
        bodyTrust: true,
        skipOwnershipBackstop: true,
        privilegedFields: [CALLBACK, PROGRESS],
        eventTypes: [],
        triggerSources: [],
      };
    case "agentCall":
      return {
        runShaping: true,
        bodyTrust: true,
        skipOwnershipBackstop: true,
        privilegedFields: [CALLBACK, PROGRESS, EVENT_TYPE],
        eventTypes: ["APP_MENTIONED"],
        triggerSources: [],
      };
    case "dailyBriefRun":
      return {
        runShaping: true,
        bodyTrust: true,
        skipOwnershipBackstop: true,
        privilegedFields: [EVENT_TYPE],
        eventTypes: [DAILY_BRIEF_EVENT],
        triggerSources: [],
      };
    case "harnessFallback":
      return {
        runShaping: true,
        bodyTrust: true,
        skipOwnershipBackstop: true,
        privilegedFields: [CALLBACK, PROGRESS, AGENT_CONFIG],
        eventTypes: [],
        triggerSources: [],
      };
    case "providerRetry":
      return {
        runShaping: true,
        bodyTrust: true,
        skipOwnershipBackstop: true,
        privilegedFields: [CALLBACK, PROGRESS, EVENT_TYPE],
        eventTypes: [AUTOMATION_EVENT],
        triggerSources: [],
      };
    /**
     * The failure chain: a chain workflow's onFailure.triggerAgent, dispatched
     * from /webhook/result when the previous agent failed (routes/webhook.ts).
     *
     * PROGRESS is granted because that dispatch sends a progressUrl, and without
     * it progressTargetOf yields nothing (lib/data-plane.ts) and the escalation
     * agent reports no live progress. Safe to add now rather than earlier: the
     * chain HANDOFF used to hold this kind too and needed a wider grant, and it
     * moved to `chainHandoff`, leaving the failure chain as the only holder.
     *
     * No EVENT_TYPE: that dispatch sends none. skipOwnershipBackstop stays FALSE
     * — it sends no conversationId either, so shouldRunOwnershipBackstop is
     * already inert for it, and an exemption would be granting something this
     * caller has never needed.
     */
    case "agentTrigger":
      return {
        runShaping: true,
        bodyTrust: true,
        skipOwnershipBackstop: false,
        privilegedFields: [CALLBACK, PROGRESS],
        eventTypes: [],
        triggerSources: [],
      };
    case "experimentRun":
      return {
        runShaping: true,
        bodyTrust: true,
        skipOwnershipBackstop: true,
        privilegedFields: [CALLBACK, PROGRESS, EVENT_TYPE],
        eventTypes: ["APP_MENTIONED"],
        triggerSources: [],
      };
    case "aiCardContinuation":
      return {
        runShaping: true,
        bodyTrust: true,
        skipOwnershipBackstop: true,
        privilegedFields: [CALLBACK, PROGRESS, AGENT_CONFIG, PROVIDER_CONFIGS],
        eventTypes: [],
        triggerSources: [],
      };
    case "proactivityDraft":
      return {
        runShaping: true,
        bodyTrust: true,
        skipOwnershipBackstop: true,
        privilegedFields: [SKILLS, EVENT_TYPE, AGENT_CONFIG, PROVIDER_CONFIGS],
        eventTypes: [PROACTIVITY_EVENT],
        triggerSources: [],
      };
    case "slackMention":
      return {
        runShaping: true,
        bodyTrust: true,
        skipOwnershipBackstop: true,
        privilegedFields: [SLACK, TRIGGER_SOURCE, EVENT_TYPE, PROGRESS, AGENT_CONFIG, PROVIDER_CONFIGS],
        eventTypes: ["APP_MENTIONED", "DIRECT_MESSAGE"],
        triggerSources: ["slack"],
      };
    case "channelRun":
      return {
        runShaping: true,
        bodyTrust: true,
        skipOwnershipBackstop: true,
        privilegedFields: [CHANNEL, TRIGGER_SOURCE, EVENT_TYPE, PROGRESS, AGENT_CONFIG, PROVIDER_CONFIGS],
        eventTypes: ["APP_MENTIONED", "DIRECT_MESSAGE"],
        triggerSources: [...MESSAGING_CHANNEL_KEYS],
      };
  }
}

/**
 * `capabilitiesFor` has no `default:` on purpose. The switch covers the whole
 * union and the function is declared to return `ActorCapabilities`, so adding a
 * kind without an arm fails the build ("not all code paths return a value")
 * rather than silently inheriting someone else's permissions.
 */


// ── resolvers: the only way an actor comes into existence ─────────────────────
//
// Each takes RAW request material, not a pre-verified object. A caller cannot
// hand in something shaped like a verified event, because no resolver accepts
// one — verification happens here, against the signing key and the database.

interface RawEventInput {
  /** `req.headers[EVENT_HEADER]`, unparsed. */
  eventHeader: unknown;
  /** The Spaces app id the token's `app` claim must name (the agent's app). */
  appId: string;
  /** The exact bytes the signature covers. */
  rawBody: Buffer;
}

/**
 * The purposes Spaces signs into an event token, and which actor kind each may
 * become. The purpose is the authority: an event token is only ever worth what
 * its purpose says, so a purpose with no entry here cannot produce an actor.
 *
 * Spaces sets `prp` on EVERY event token — `event:${eventType}`, unconditional,
 * inside the ES256-signed payload (apps/backend/src/claw/events.ts:61, signed
 * via signEs256). It has done so since `mintEventToken` was introduced in the
 * same commit, so a token without a purpose has never come from Spaces.
 *
 * The mention entries are derived from MENTION_EVENTS rather than written out,
 * so the purposes that produce a spacesMention actor and the eventTypes that
 * actor may send cannot drift apart.
 */
const MENTION_PURPOSES: readonly string[] = MENTION_EVENTS.map((e) => `event:${e}`);

const ACTOR_KIND_BY_PURPOSE: Readonly<Record<string, SpacesActorKind>> = Object.freeze({
  [FLOW_ACTION_PURPOSE]: "flowCard",
  ...Object.fromEntries(MENTION_PURPOSES.map((p) => [p, "spacesMention" as const])),
});

/**
 * What a surface owes a caller for a given VERIFIED purpose.
 *
 *   proceed  this surface runs it
 *   refuse   401; the token is for a different surface, or names no purpose
 *   ignore   200 and nothing started — a purpose this surface has always
 *            accepted and dropped, kept so Spaces sees no new delivery failure
 *
 * A policy only routes; the kind still comes from ACTOR_KIND_BY_PURPOSE, and a
 * policy that says `proceed` for a purpose the table maps elsewhere is refused
 * below rather than trusted.
 */
type PurposeDecision = "proceed" | "refuse" | "ignore";

/** The mention surface (POST /webhook/app/:appId). */
const mentionPurposePolicy = (purpose: string): PurposeDecision =>
  MENTION_PURPOSES.includes(purpose) ? "proceed" : purpose === FLOW_ACTION_PURPOSE ? "refuse" : "ignore";

/** The flow-card surface: its own purpose, and nothing else. */
const flowPurposePolicy = (purpose: string): PurposeDecision =>
  purpose === FLOW_ACTION_PURPOSE ? "proceed" : "refuse";

/**
 * Signature, purpose, replay, principal and agent — everything true of any
 * event token, with the purpose policy supplied by the surface.
 *
 * ORDER MATTERS and matches what the routes did before: every refusal happens
 * BEFORE the jti is claimed, so a token refused here is not also burned; the
 * principal and agent lookups happen after, so their 404s are unchanged.
 */
async function verifiedEventFor(
  args: RawEventInput,
  policy: (purpose: string) => PurposeDecision,
  expectedKind: SpacesActorKind,
): Promise<
  | { ok: true; decision: "proceed" | "ignore"; event: SpacesEvent; clawAgentId: string; orgId: string; agentSlug: string }
  | { ok: false; status: number; error: string }
> {
  if (!args.appId) return { ok: false, status: 400, error: "appId is required" };

  const ev = await verifySpacesEvent(args.eventHeader, args.appId, args.rawBody);
  if (typeof ev === "string") return { ok: false, status: 401, error: "invalid event token" };

  // A token with no purpose is evidence of nothing, and one minted for another
  // surface is not evidence for this one. Both refused rather than defaulted.
  const purpose = typeof ev.purpose === "string" ? ev.purpose.trim() : "";
  if (!purpose) return { ok: false, status: 401, error: "invalid event token" };

  const decision = policy(purpose);
  if (decision === "refuse") return { ok: false, status: 401, error: "invalid event token" };
  // The table, not the policy, decides what a purpose is worth. Reached only
  // when the two disagree, which is a bug rather than a request we can serve.
  if (decision === "proceed" && ACTOR_KIND_BY_PURPOSE[purpose] !== expectedKind) {
    return { ok: false, status: 401, error: "invalid event token" };
  }

  if (!(await claimEventJti(ev.jti))) return { ok: false, status: 401, error: "event replayed" };

  // Installs replaced principals (spaces-agent-client.ts): the agent is the
  // app's, and must be installed in the token's workspace to be reachable there.
  const agent = await prisma.agent.findUnique({
    where: { spacesAppId: args.appId },
    select: { id: true, slug: true, orgId: true },
  });
  if (!agent || !(await findAgentInstall(agent.id, ev.workspaceId).catch(() => null))) {
    return { ok: false, status: 404, error: "Agent not found" };
  }

  return {
    ok: true,
    decision,
    event: ev,
    clawAgentId: agent.id,
    orgId: agent.orgId,
    agentSlug: agent.slug,
  };
}

/**
 * The Spaces user behind a verified event, as a Claw user.
 *
 * FAIL CLOSED. An unresolved Spaces identity is never used as a Claw user id —
 * the raw Spaces string is not a user we know, and treating it as one is how a
 * run ends up acting for nobody in particular.
 */
async function clawUserFor(spacesUserId: string, workspaceId: string): Promise<string | undefined> {
  return resolveClawUserIdForSpacesIdentity(spacesUserId, workspaceId).catch(() => undefined);
}

/**
 * What a verified flow-card click yields.
 *
 * Carries the token's own workspace and clicker beside the actor because the
 * route needs them for things the actor does not describe: which workspace the
 * agent posts into, and whether the body names the same person the token does.
 * Both are the TOKEN's claims, already verified — they are not a second
 * identity for anything to act as.
 */
export type FlowClickResult =
  | { ok: true; actor: VerifiedActor; spacesUserId: string; workspaceId: string; agentSlug: string }
  | { ok: false; status: number; error: string };

/**
 * A click on a flow card an agent posted.
 *
 * Verifies the token and CLAIMS ITS JTI, so it must be called exactly once per
 * request. The route calls this instead of verifying separately — two passes
 * would mean the second one rejecting the first one's claim as a replay.
 */
export async function actorFromFlowClick(args: RawEventInput): Promise<FlowClickResult> {
  const ev = await verifiedEventFor(args, flowPurposePolicy, "flowCard");
  if (!ev.ok) return ev;
  const userId = await clawUserFor(ev.event.spacesUserId, ev.event.workspaceId);
  if (!userId) {
    return { ok: false, status: 403, error: "clicker has no Claw identity in this workspace" };
  }
  return {
    ok: true,
    actor: seal({ kind: "flowCard", userId, orgId: ev.orgId, agentSlug: ev.agentSlug }),
    spacesUserId: ev.event.spacesUserId,
    workspaceId: ev.event.workspaceId,
    agentSlug: ev.agentSlug,
  };
}

/**
 * The actor for an artifact-app run — a run an app in the dashboard starts on
 * its user's behalf (routes/artifact-app-agents.ts).
 *
 * Evidence the route has already established before calling: the requester is
 * authenticated (getRequesterId), and the agent row was looked up with
 * `orgId_slug` on the REQUESTER's org, so the agent's org and the subject's are
 * the same value by construction rather than by assumption.
 *
 * The grant this kind carries already matched this caller exactly — callbackUrl,
 * progressUrl, the `artifact_app` event type, agentConfig and providerConfigs,
 * all built server-side here — so wiring it needed no widening. It is the one
 * kind that was waiting for its minter rather than for a decision.
 */
export function actorForArtifactApp(args: {
  userId: string | undefined;
  orgId: string | undefined;
  agentSlug: string | undefined;
}): SpacesActorResult {
  const userId = args.userId?.trim();
  const orgId = args.orgId?.trim();
  const agentSlug = args.agentSlug?.trim();
  if (!userId) return { ok: false, status: 401, error: "an artifact-app run names no user" };
  if (!orgId) return { ok: false, status: 403, error: "an artifact-app run names no organization" };
  if (!agentSlug) return { ok: false, status: 400, error: "an artifact-app run names no agent" };
  return { ok: true, actor: seal({ kind: "artifactApp", userId, orgId, agentSlug }) };
}


/**
 * The actor for a conversation-mode queue drain.
 *
 * Its evidence is the QueuedMessage record's own TOP-LEVEL fields. Those are
 * written by claw-auth itself at enqueue time and are the only identity on the
 * record the drain may use — never anything nested in `dispatchPayload`, which
 * is a replayed blob that a stored-payload drain (a different path) owns.
 *
 * `eventType` is checked against the grant's own allowlist rather than trusted,
 * because the lock-contention requeue copies it out of a stored recovery payload
 * written by eight different dispatch sites: by the time it reaches here it is an
 * unbounded string. An unrecognised value FAILS CLOSED — no actor, which the
 * caller turns into a thrown drain rather than an actorless dispatch, so the
 * queue slot is released and the user is told.
 *
 * `orgId` is resolved by the caller through its existing ladder (record → user
 * row → session context → latest run → agent row) and is required non-empty
 * here; the caller already throws when that ladder yields nothing.
 */
export function actorForQueueDrain(args: {
  userId: string | undefined;
  orgId: string | undefined;
  agentSlug: string | undefined;
  eventType: unknown;
}): SpacesActorResult {
  const userId = args.userId?.trim();
  const orgId = args.orgId?.trim();
  const agentSlug = args.agentSlug?.trim();
  if (!userId) return { ok: false, status: 403, error: "queued record names no user" };
  if (!orgId) return { ok: false, status: 403, error: "queued record has no resolvable org" };
  if (!agentSlug) return { ok: false, status: 400, error: "queued record names no agent" };
  const eventType = typeof args.eventType === "string" ? args.eventType : "";
  if (!(QUEUE_DRAIN_EVENTS as readonly string[]).includes(eventType)) {
    return {
      ok: false,
      status: 400,
      error: `queued record carries an eventType this drain does not replay: "${String(args.eventType)}"`,
    };
  }
  return { ok: true, actor: seal({ kind: "queueDrain", userId, orgId, agentSlug, eventType }) };
}

/**
 * The actor for a VERBATIM queue drain — the one that replays a stored
 * dispatchPayload instead of rebuilding a thin body.
 *
 * Same evidence as actorForQueueDrain, and deliberately the same checks: the
 * record's own TOP-LEVEL fields, never anything nested in the blob. It is a
 * separate KIND rather than a wider `queueDrain` because the two doors have
 * different authorization contracts — this one replays a body someone else
 * built, so it needs that body's fields, and the rebuilding drain must not
 * inherit them.
 *
 * The kind is a LITERAL at the single call site. Nothing reads an actor kind out
 * of stored text, and nothing picks one from the blob's SHAPE — which is what
 * made an earlier attempt at this unsafe. Which of the two writers a record came
 * from changes only what the ALLOWLIST lets through, never who is acting.
 */
export function actorForQueueReplay(args: {
  userId: string | undefined;
  orgId: string | undefined;
  agentSlug: string | undefined;
  eventType: unknown;
}): SpacesActorResult {
  const userId = args.userId?.trim();
  const orgId = args.orgId?.trim();
  const agentSlug = args.agentSlug?.trim();
  if (!userId) return { ok: false, status: 403, error: "queued record names no user" };
  if (!orgId) return { ok: false, status: 403, error: "queued record has no resolvable org" };
  if (!agentSlug) return { ok: false, status: 400, error: "queued record names no agent" };
  const eventType = typeof args.eventType === "string" ? args.eventType : "";
  if (!(QUEUE_DRAIN_EVENTS as readonly string[]).includes(eventType)) {
    return {
      ok: false,
      status: 400,
      error: `queued record carries an eventType this drain does not replay: "${String(args.eventType)}"`,
    };
  }
  return { ok: true, actor: seal({ kind: "queueReplay", userId, orgId, agentSlug, eventType }) };
}

/**
 * The actor for a Spaces automation firing (Site 4, POST /webhook/automation).
 *
 * Its provenance is the three entries of handleAutomationWebhook, all
 * server-vouched: the HTTP route sits behind requireSpacesService (a SIGNED,
 * path-bound service assertion with jti replay protection — not a shared static
 * key), STRIPS body identity and FORCES the agent-owned decision server-side
 * (webhook.ts); the queued re-admission replays the route's own forced body;
 * the error-pipeline entry resolves its user from the agent row. Every argument
 * here is therefore server-resolved — the path agent's org, the ladder-resolved
 * claw user (or AGENT_RUN_USER for an agent-owned firing) — never a caller's
 * claim. What authorises skipping the owner's whitelist for agent-owned runs is
 * the Spaces-side admin approval of the automation itself, which this service
 * takes on trust across the boundary (recorded in the tracker as such).
 */
export function actorForAutomation(args: {
  userId: string | undefined;
  orgId: string | undefined;
  agentSlug: string | undefined;
}): SpacesActorResult {
  const userId = args.userId?.trim();
  const orgId = args.orgId?.trim();
  const agentSlug = args.agentSlug?.trim();
  if (!userId) return { ok: false, status: 403, error: "an automation firing names no user" };
  if (!orgId) return { ok: false, status: 403, error: "an automation firing names no organization" };
  if (!agentSlug) return { ok: false, status: 400, error: "an automation firing names no agent" };
  return { ok: true, actor: seal({ kind: "automation", userId, orgId, agentSlug }) };
}

/**
 * The actor for a Spaces chat turn — the `/ai` screen and the Spaces chat stream.
 *
 * Its evidence is the VERIFIED CREDENTIAL: the same pair `requireAuth` recorded
 * after checking a Spaces session cookie, a Spaces delegation token or a run
 * token (middleware/require-auth.ts). Nothing a caller chose — no header, no
 * body field — reaches this.
 *
 * Separate from `user` on purpose. `user` is granted nothing, which is what
 * makes a credential unable to shape a run; this kind exists because claw-auth
 * builds the chat dispatch body ITSELF and that body legitimately carries four
 * gated fields. Widening `user` instead would hand those to every
 * credential-bearing caller.
 */
export function actorForSpacesChat(args: {
  userId: string | undefined;
  orgId: string | undefined;
  agentSlug: string | undefined;
}): SpacesActorResult {
  const userId = args.userId?.trim();
  const orgId = args.orgId?.trim();
  const agentSlug = args.agentSlug?.trim();
  if (!userId) return { ok: false, status: 401, error: "this chat turn names no authenticated user" };
  if (!orgId) return { ok: false, status: 403, error: "the authenticated user has no organization" };
  if (!agentSlug) return { ok: false, status: 400, error: "this chat turn names no agent" };
  return { ok: true, actor: seal({ kind: "spacesChat", userId, orgId, agentSlug }) };
}

/**
 * The actor for an agent-call card click — a `flowCard` click upgraded to the
 * one capability that operation needs, and nothing else.
 *
 * WHY AN UPGRADE AT ALL. The run this dispatches must carry
 * `eventType: APP_MENTIONED`, which the runtime reads twice: it gates injecting
 * the `spaces` subagent (xyne-claw routes/run.ts) and the thread presentation
 * tools (xyne-claw presentation-catalog.ts, an explicit allowlist). Without it
 * the called agent cannot read the room and cannot post cards. `flowCard` is
 * granted no event type at all, so the capability has to come from somewhere —
 * and widening `flowCard` would hand it to every other card click too.
 *
 * WHAT JUSTIFIES IT. Not "the clicker could have @-mentioned the agent
 * instead" — that was investigated and is FALSE in both directions: the mention
 * path authorises on Spaces app installation and the agent's own invocation
 * whitelist, with no scope/owner/shares predicate and no admin bypass, while
 * this path authorises on scope/owner/shares with an unrestricted predicate for
 * CLAW_ADMINs. Neither is a subset of the other, so equivalence proves nothing.
 *
 * What justifies it is the card's own provenance: an ES256 Spaces click token
 * whose purpose is `event:flow_action`, whose jti is claimed so it cannot be
 * replayed, from an ACTIVE principal in the token's workspace (all above, in
 * actorFromFlowClick) — plus claw-auth's OWN hmac over the card payload, which
 * proves the target slug and task were minted by propose-agent-call rather than
 * composed by a caller. What the grant buys is narrow: one field with one legal
 * value, changing how the run is TOOLED, never who may run it or which agent
 * runs. Those stay with the run layer's unconditional invocation whitelist and
 * `(org, slug)` resolution (lib/start-run.ts), which no actor can influence.
 *
 * The signed payload is rebuilt HERE from these arguments rather than accepted
 * ready-made, so a caller cannot verify one card and mint for another target.
 * `verifyCardSignature` is injected because the hmac lives in routes/mcp.ts and
 * this module must not import a route; the single call site is what keeps the
 * ordering honest, and a mutation control proves removing it is detected.
 */
export function actorForAgentCall(args: {
  /** The actor this click already produced. Re-checked, not assumed. */
  clickActor: unknown;
  /** The route's own resolution of the clicker, from the click context. */
  callerUserId: string | undefined;
  /** Slug + org of the server-resolved, enabled, visibility-filtered target row. */
  targetAgentSlug: string;
  targetAgentOrgId: string;
  card: { proposerAgentSlug: string; conversationId: string; task: string; signature: string };
  verifyCardSignature: (payload: Record<string, unknown>, signature: string) => boolean;
}): SpacesActorResult {
  const click = args.clickActor;
  if (!isVerifiedActor(click) || click.kind !== "flowCard") {
    return { ok: false, status: 401, error: "agent-call requires a verified flow click" };
  }
  // The clicker resolved two ways — workspace-scoped in the click token
  // (clawUserFor) and unscoped from the click context — must agree. A divergence
  // is not something to pick a winner from.
  if (!args.callerUserId || click.userId !== args.callerUserId) {
    return { ok: false, status: 403, error: "the click does not belong to this caller" };
  }
  // The token-proven org must be the org the target was resolved in. The target's
  // org is NOT used as the subject: it descends from the card's unsigned
  // spacesAppId, so this comparison is what keeps that field out of the run's
  // authority rather than promoting it into it.
  if (!click.orgId || !args.targetAgentOrgId || click.orgId !== args.targetAgentOrgId) {
    return { ok: false, status: 403, error: "the click's org is not the target agent's" };
  }
  const signed = {
    actionType: "agent-call",
    targetAgentSlug: args.targetAgentSlug,
    task: args.card.task,
    proposerAgentSlug: args.card.proposerAgentSlug,
    conversationId: args.card.conversationId,
  };
  if (!args.card.signature || !args.verifyCardSignature(signed, args.card.signature)) {
    return { ok: false, status: 401, error: "agent-call card signature does not cover this run" };
  }
  return {
    ok: true,
    actor: seal({
      kind: "agentCall",
      userId: click.userId,
      orgId: click.orgId,
      agentSlug: args.targetAgentSlug,
    }),
  };
}

/**
 * What a verified Spaces event yields at the mention surface.
 *
 * Three outcomes, because the route has always had three answers and this moves
 * the decision rather than changing it:
 *
 *   actor         a mention purpose whose sender resolves to a Claw user
 *   unattributed  a mention purpose whose sender does not resolve YET. The route
 *                 continues exactly as before — it JIT-mirrors the user from
 *                 Spaces and retries, and sends the setup template on a DM
 *                 (routes/webhook.ts:1056-1085) — but with no actor, so the run
 *                 keeps LEAST_PRIVILEGE. Refusing here instead would suppress
 *                 mentions that work today: this lookup is workspace-scoped and
 *                 the route's is not (lib/users-jit.ts:77-93).
 *   ignored       a purpose this surface does not run. 200, nothing started.
 *
 * `event` rides along because the route needs the token itself for things the
 * actor does not describe: exchanging it for the agent's on-behalf-of Spaces
 * auth, and scoping the run to the token's workspace.
 */
export type SpacesEventOutcome =
  | {
      kind: "actor";
      actor: VerifiedActor;
      event: SpacesEvent;
      clawAgentId: string;
      orgId: string;
      agentSlug: string;
    }
  | { kind: "unattributed"; event: SpacesEvent; clawAgentId: string; orgId: string; agentSlug: string }
  | { kind: "ignored"; event: SpacesEvent }
  | { kind: "refused"; status: number; error: string };

/**
 * A mention, DM or other Spaces event delivered to an agent's app.
 *
 * Verifies the token and CLAIMS ITS JTI, so it must be called exactly once per
 * request — the route must not verify again.
 */
export async function actorFromSpacesEvent(args: RawEventInput): Promise<SpacesEventOutcome> {
  const ev = await verifiedEventFor(args, mentionPurposePolicy, "spacesMention");
  if (!ev.ok) return { kind: "refused", status: ev.status, error: ev.error };
  if (ev.decision === "ignore") return { kind: "ignored", event: ev.event };

  // The signed purpose must agree with the eventType in the bytes it was signed
  // over. `bh` already binds the body, and Spaces derives both from the same
  // object, so for real traffic these cannot differ — this catches a minting
  // bug rather than a forgery, and makes the SIGNED purpose authoritative over
  // the one body field that decides whether the ownership backstop is skipped.
  if (!purposeMatchesBody(ev.event.purpose, args.rawBody)) {
    return { kind: "refused", status: 401, error: "invalid event token" };
  }

  const rest = { event: ev.event, clawAgentId: ev.clawAgentId, orgId: ev.orgId, agentSlug: ev.agentSlug };
  const userId = await clawUserFor(ev.event.spacesUserId, ev.event.workspaceId);
  if (!userId) return { kind: "unattributed", ...rest };

  return {
    kind: "actor",
    actor: seal({
      kind: "spacesMention",
      userId,
      orgId: ev.orgId,
      agentSlug: ev.agentSlug,
      verifiedSenderId: userId,
    }),
    ...rest,
  };
}

/**
 * `prp === "event:" + eventType` over the EXACT signed bytes, not `req.body`:
 * the hash in the token covers these, so anything parsed from them is as bound
 * as the purpose is. Unparseable or non-string => false, never a pass.
 */
function purposeMatchesBody(purpose: string | undefined, rawBody: Buffer): boolean {
  if (!purpose) return false;
  let eventType: unknown;
  try {
    eventType = (JSON.parse(rawBody.toString("utf8")) as { eventType?: unknown }).eventType;
  } catch {
    return false;
  }
  return typeof eventType === "string" && purpose === `event:${eventType}`;
}

/**
 * The run that just finished, for work its result triggers.
 *
 * Takes ONLY a session id: identity comes from the AgentRun row, so a caller
 * supplies nothing about who the follow-up acts for. The result token the
 * callback route already verified is what binds the caller to this session.
 *
 * A lookup FAILURE and a MISSING row are different and both refuse — a database
 * error is an unknown binding, not an absent one.
 */
export async function actorFromResultCallback(
  sessionId: string,
  kind: "continuation" | "agentTrigger" | "goalRefire" | "chainHandoff",
): Promise<SpacesActorResult> {
  if (!sessionId) return { ok: false, status: 400, error: "sessionId is required" };
  let run: Awaited<ReturnType<typeof agentRunRepository.findBySessionId>>;
  try {
    run = await agentRunRepository.findBySessionId(sessionId);
  } catch {
    return { ok: false, status: 503, error: "run lookup failed" };
  }
  if (!run) return { ok: false, status: 404, error: "no run for this session" };
  if (!run.userId || !run.orgId) {
    return { ok: false, status: 403, error: "run has no owner" };
  }
  return {
    ok: true,
    actor: seal(
      kind === "agentTrigger"
        ? { kind: "agentTrigger", userId: run.userId, orgId: run.orgId, agentSlug: run.agentSlug }
        : {
            kind,
            userId: run.userId,
            orgId: run.orgId,
            agentSlug: run.agentSlug,
            parentSessionId: sessionId,
          },
    ),
  };
}
