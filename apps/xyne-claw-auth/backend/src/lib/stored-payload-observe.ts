/**
 *
 * Human explanation of this file :
 *
 * Observation only. Four places replay a run payload that was stored earlier —
 * a queued message, a run-recovery state, a local-harness fallback blob, a goal
 * row — and nobody has ever written down what those payloads are allowed to
 * contain. This reports the gap so the real shape can be learned from
 * production rather than guessed from reading.
 *
 * It enforces NOTHING. No rejection, no stripping, no reconstruction. A
 * violation is a log line.
 *
 * Two rules it exists to respect :
 *
 *  - Schemas are PER LAYER, not one shared union. The four layers genuinely
 *    store different things, and the goal layer has three producers that store
 *    a full run body, a nine-field subset, and a four-field stub
 *    ({ channel, agentSlug, userId, orgId }). Holding every layer to the union
 *    would report that stub as broken when it is intentional.
 *
 *  - `required` is the minimum its own CONSUMER actually needs, never "the
 *    fields a run usually has". For the goal layer the refire validates only
 *    userId and orgId, so that is all that is required there. Anything wider
 *    would manufacture missing-field noise for payloads that work today.
 *
 * Nothing here ever touches a payload VALUE. It reads Object.keys and reports
 * names, because the blobs carry user text and credentials (provider API keys
 * reach three of the four layers) and a logger that serialises its arguments
 * would copy them into the log pipeline.
 *
 */

import { createLogger } from "../logger.js";

const log = createLogger("stored-payload");

export type StoredPayloadLayer = "queue" | "recovery" | "harness" | "goal";

/** Fields every layer may carry: the run-body core plus the replay plumbing. */
const COMMON = [
  "task", "context", "agentSlug", "conversationId", "piSessionConversationId",
  "userId", "orgId", "workspaceId", "channelId", "channelName", "senderName",
  "traceId", "idempotencyKey", "sessionId", "eventType", "triggerSource",
  "callbackUrl", "progressUrl", "resultForwardUrl",
  "agentConfig", "provider", "providerOrder", "providerOverride",
  "providerConfigs", "subagentProviders", "subagentProviderMode",
  "skills", "attachments", "contextFiles", "attachedContext",
  "additionalInstructions", "optimizations", "projectId", "projectName",
  "experiment", "recordingRefs",
  "detached", "fastMode", "isRegenerate", "compactBeforeRun", "resolveMentions",
  "resumedFromHandoff", "generateFollowUpSuggestions",
  "__persistedByCaller", "__skipUserMessagePersist",
] as const;

interface LayerSchema {
  /** Field names this layer's producers are known to write. */
  allowed: ReadonlySet<string>;
  /** The minimum its own consumer needs. Deliberately small — see the file doc. */
  required: readonly string[];
}

const SCHEMAS: Record<StoredPayloadLayer, LayerSchema> = {
  // webhook mention payload and buildChannelRun's body, replayed verbatim by
  // redispatchStoredQueuedMessage.
  queue: {
    allowed: new Set<string>([...COMMON, "slackDelivery", "channelDelivery"]),
    required: ["userId", "task", "agentSlug"],
  },
  // RecoveryDispatchPayload. The worker checks orgId itself before dispatching.
  recovery: {
    // jobId: the scheduled-jobs worker stamps its job row id on the payload.
    allowed: new Set<string>([...COMMON, "slackDelivery", "channelDelivery", "jobId"]),
    required: ["userId", "orgId", "task", "agentSlug", "conversationId"],
  },
  // run-stream / agent-chat / webhook bodies stashed for the local-harness
  // server fallback. Carries sessionId on purpose so the replay keeps the row.
  harness: {
    allowed: new Set<string>([...COMMON, "agentHandoff", "localSandbox", "workspace", "researchContext"]),
    required: ["userId", "task"],
  },
  // Three producers, three shapes. The refire validates userId and orgId and
  // overwrites task from the relooper, so nothing else can be required.
  goal: {
    allowed: new Set<string>([...COMMON, "channel", "condition", "maxTurns"]),
    required: ["userId", "orgId"],
  },
};

/**
 * Report, never enforce. `correlationId` should be an id already safe to log
 * (rootSessionId, harness runId, goal id) — not a payload value.
 */
export function observeStoredPayload(
  layer: StoredPayloadLayer,
  payload: Record<string, unknown> | null | undefined,
  correlationId: string,
): void {
  try {
    if (!payload || typeof payload !== "object") return;
    const schema = SCHEMAS[layer];
    const present = Object.keys(payload);

    const unknown = present.filter((k) => !schema.allowed.has(k));
    // Absent OR explicitly undefined both count as missing: a key set to
    // undefined does not survive the JSON round-trip these payloads take.
    const missing = schema.required.filter((k) => payload[k] === undefined);

    // Separate lines so the two findings can be alerted on independently: an
    // unknown field means the schema is stale, a missing one means a consumer
    // may be replaying something incomplete.
    if (unknown.length > 0) {
      log.warn(`[stored-payload] ${layer} replay carried unknown field names: ${unknown.join(", ")} (ref=${correlationId})`);
    }
    if (missing.length > 0) {
      log.warn(`[stored-payload] ${layer} replay missing required field names: ${missing.join(", ")} (ref=${correlationId})`);
    }
  } catch {
    // Observation must never be able to break a replay.
  }
}
