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
  const actor: VerifiedActor = value;
  switch (actor.kind) {
    case "user":
      return {
        runShaping: true,
        bodyTrust: true,
        skipOwnershipBackstop: true,
        privilegedFields: [...PRIVILEGED_BODY_FIELDS, AGENT_CONFIG, PROVIDER_CONFIGS],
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
    case "agentTrigger":
      return {
        runShaping: true,
        bodyTrust: true,
        skipOwnershipBackstop: false,
        privilegedFields: [CALLBACK],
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
