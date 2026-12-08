/**
 * What a Redis queue record may stash, and what a drain may replay from it.
 *
 * `QueuedMessage.dispatchPayload` is a schemaless blob written by two different
 * dispatch sites — the twin tag (surfaces/spaces/mention-dispatch.ts) and the
 * messaging channel run (surfaces/messaging/busy.ts) — so "whatever the first
 * dispatch built" was never a safe contract. This is the contract: an explicit
 * allowlist, applied when the record is WRITTEN and again when it is REPLAYED.
 *
 * The same shape as lib/goal-run-payload.ts, deliberately. That module is the
 * decided pattern for replaying a stored run (`/goal`), and a queue record is
 * the same problem in a different store. Two modules rather than one because
 * the field sets genuinely differ — a goal row never carries channel delivery,
 * a queue record never carries a goal's next-turn task — and a union allowlist
 * would grant each writer the other's fields.
 *
 * A leaf on purpose: it imports nothing, so both writers and the drain can
 * share it without a cycle.
 *
 * Why both ends and not just the read: stopping the write keeps new records
 * clean, but records already in Redis hold decrypted provider credentials with
 * no TTL on the queue list to age them out. Normalising only on write would
 * leave those replaying credentials for as long as the list lives; normalising
 * only on read would keep writing secrets to Redis.
 */

/** Fields a drain replays verbatim from the stored payload. */
export const QUEUED_REPLAY_FIELDS: readonly string[] = [
  "task",
  "context",
  "conversationId",
  "agentSlug",
  "eventType",
  // Overwritten with a fresh id per drained attempt, but a stored one must not
  // be an unsupported key — every record in Redis today carries it.
  "traceId",
  "channelId",
  "channelName",
  "senderName",
  "projectId",
  "projectName",
  // Provider SELECTION — names only, never credential material. The drain
  // re-resolves the credentials themselves.
  "provider",
  "providerOrder",
  "providerOverride",
  "subagentProviderMode",
  "attachments",
  // A proactively queued tag never dispatched, so its recordings belong to
  // THIS drain's message rather than to a turn that already consumed them.
  // (Unlike a goal refire, where the first turn did.)
  "recordingRefs",
  // Replayed rather than reconstructed: the messaging writer stores a
  // channel-specific transform of the agent's config (channelAgentConfig),
  // not the raw row, so the run layer cannot rebuild it from the agent.
  "agentConfig",
  "fastMode",
  "compactBeforeRun",
  // Plan mode, when the original mention was eligible for it.
  "mode",
  // Replayed rather than reconstructed: a body may only carry what the actor is
  // granted, so "reconstructing" these would mean adding fields the grant
  // forbids. They are CONFIG.internalUrl literals either way, and the run layer
  // loses live progress reporting without progressUrl (lib/data-plane.ts).
  "callbackUrl",
  "progressUrl",
  // The messaging writer's own fields.
  "triggerSource",
  "channelDelivery",
  "idempotencyKey",
  "additionalInstructions",
  "optimizations",
];

/**
 * Fields removed, each with the reason. Named rather than silently dropped: a
 * reader of a drain log should be able to see what was taken out and why.
 */
export const QUEUED_DROPPED_FIELDS: Readonly<Record<string, string>> = Object.freeze({
  // Identity — mirrors IDENTITY_FIELDS (surfaces/spaces/schema.ts). The queue
  // record's own top-level columns are the authority; a blob must not carry a
  // second, editable copy of who the run acts as.
  userId: "identity — the record's own column is the authority",
  userName: "identity — the record's own column is the authority",
  userEmail: "identity — the record's own column is the authority",
  orgId: "identity — the record's own column is the authority",
  workspaceId: "identity — the record's own column is the authority",
  spacesUserId: "identity — the record's own column is the authority",
  senderId: "identity — the record's own column is the authority",
  // The D1 decision: credentials are re-resolved per drain, never stored.
  providerConfigs: "credential material — re-resolved per drain, never replayed",
  sessionToken: "credential material — the run layer mints its own per run",
  // Verified no-op rather than a behaviour change: the run layer loads the
  // agent's attached skills from the same agent row the writer read
  // (lib/start-run.ts resolves them, and agent-attached skills win a slug
  // collision against body-supplied ones).
  skills: "reconstructed from the agent's attached skills (lib/start-run.ts)",
});

export type QueuedPayloadNormalised =
  | { ok: true; body: Record<string, unknown>; dropped: string[] }
  /** At least one key is in neither list. Fail closed: do not dispatch. */
  | { ok: false; unsupported: string[] };

/**
 * The replay body for a stored queue payload, or a refusal.
 *
 * FAILS CLOSED on an unknown key. A writer that starts stashing a new field
 * gets a loud refusal rather than a run that silently lost it — which is the
 * failure mode a permissive spread would have given us. The drain's caller
 * already handles a throw by releasing the conversation slot and posting the
 * dropped-message notice, so a refused record degrades rather than wedging the
 * queue.
 */
export function normalizeQueuedRunPayload(stored: unknown): QueuedPayloadNormalised {
  const source = (stored && typeof stored === "object" && !Array.isArray(stored)
    ? stored
    : {}) as Record<string, unknown>;
  const body: Record<string, unknown> = {};
  const dropped: string[] = [];
  const unsupported: string[] = [];

  for (const [key, value] of Object.entries(source)) {
    if (QUEUED_REPLAY_FIELDS.includes(key)) body[key] = value;
    else if (key in QUEUED_DROPPED_FIELDS) dropped.push(key);
    else unsupported.push(key);
  }

  if (unsupported.length > 0) return { ok: false, unsupported };
  return { ok: true, body, dropped };
}

/**
 * The subset of a dispatch body that may be persisted on a queue record.
 * Applied at WRITE so no new record carries a credential again.
 *
 * Unknown keys are simply not persisted here, rather than refused: refusing
 * would fail a user's message because of an unrelated dispatch field, and the
 * record's purpose is replay — anything outside the replay set has no use in
 * it. The read side is where an unknown key is an error, because there it means
 * the record disagrees with this contract.
 */
export function queuedRunPayloadForPersist(dispatchBody: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of QUEUED_REPLAY_FIELDS) {
    if (dispatchBody[key] !== undefined) out[key] = dispatchBody[key];
  }
  return out;
}
