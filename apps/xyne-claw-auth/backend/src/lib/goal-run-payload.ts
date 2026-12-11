/**
 * What an ActiveGoal row may stash, and what a refire may replay from it.
 *
 * `ActiveGoal.runPayload` is a schemaless Json column written by three
 * different dispatch sites, so "whatever the first turn sent" was never a safe
 * contract. This is the contract: an explicit allowlist, applied when the row
 * is CREATED and again when a turn is REPLAYED.
 *
 * A leaf on purpose — it imports nothing, so the writers (the mention path, the
 * flow goal card) and the reader (the relooper) can all share it without a
 * cycle.
 *
 * Why both ends and not just the read: stopping the write keeps new rows clean,
 * but historical rows already hold fields nobody should replay — including
 * decrypted provider credentials. Normalising only on write would leave those
 * rows replaying them forever; normalising only on read would keep writing
 * secrets to Postgres.
 */

/** Fields a refire replays verbatim from the stored payload. */
export const GOAL_REPLAY_FIELDS: readonly string[] = [
  "task",
  "context",
  "conversationId",
  "channelId",
  "channelName",
  "agentSlug",
  "eventType",
  // Provider SELECTION — names only, never credential material. The refire
  // re-resolves the credentials themselves and checks these still hold.
  "provider",
  "providerOrder",
  "providerOverride",
  "attachments",
  "senderName",
  "projectId",
  "projectName",
  "compactBeforeRun",
  "fastMode",
  // Replayed rather than reconstructed: a body may only carry what the actor is
  // granted, so "reconstructing" these would mean adding fields the grant
  // forbids. They are CONFIG.internalUrl literals either way, and the run layer
  // loses live progress reporting without progressUrl (lib/data-plane.ts).
  "callbackUrl",
  "progressUrl",
  // The messaging writer's only non-identity field (surfaces/messaging/inbound.ts).
  "channel",
];

/**
 * Fields removed, each with the reason. Named rather than silently dropped: a
 * reader of a refire log should be able to see what was taken out and why.
 */
export const GOAL_DROPPED_FIELDS: Readonly<Record<string, string>> = Object.freeze({
  userId: "identity — the row's own column is the authority",
  orgId: "identity — the row's own column is the authority",
  workspaceId: "identity — the row's own column is the authority",
  providerConfigs: "credential material — re-resolved per turn, never replayed",
  agentConfig: "reconstructed from the agent row (lib/start-run.ts)",
  skills: "reconstructed from the agent's attached skills (lib/start-run.ts)",
  recordingRefs: "belongs to the first turn's message only",
});

export type GoalPayloadNormalised =
  | { ok: true; body: Record<string, unknown>; dropped: string[] }
  /** At least one key is in neither list. Fail closed: do not dispatch. */
  | { ok: false; unsupported: string[] };

/**
 * The replay body for a stored payload, or a refusal.
 *
 * FAILS CLOSED on an unknown key. A writer that starts stashing a new field
 * gets a loud refusal rather than a run that silently lost it — which is the
 * failure mode a permissive spread would have given us.
 */
export function normalizeGoalRunPayload(stored: unknown): GoalPayloadNormalised {
  const source = (stored && typeof stored === "object" && !Array.isArray(stored)
    ? stored
    : {}) as Record<string, unknown>;
  const body: Record<string, unknown> = {};
  const dropped: string[] = [];
  const unsupported: string[] = [];

  for (const [key, value] of Object.entries(source)) {
    if (GOAL_REPLAY_FIELDS.includes(key)) body[key] = value;
    else if (key in GOAL_DROPPED_FIELDS) dropped.push(key);
    else unsupported.push(key);
  }

  if (unsupported.length > 0) return { ok: false, unsupported };
  return { ok: true, body, dropped };
}

/**
 * The subset of a first-turn dispatch body that may be persisted on the goal
 * row. Applied at CREATE so no new row carries a credential again.
 *
 * Unknown keys are simply not persisted here, rather than refused: refusing
 * would fail a user's `/goal` because of an unrelated dispatch field, and the
 * row's purpose is replay — anything outside the replay set has no use in it.
 * The read side is where an unknown key is an error, because there it means the
 * row disagrees with this contract.
 */
export function goalRunPayloadForPersist(dispatchBody: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of GOAL_REPLAY_FIELDS) {
    if (dispatchBody[key] !== undefined) out[key] = dispatchBody[key];
  }
  return out;
}
