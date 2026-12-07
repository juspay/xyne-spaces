import { describe, expect, it } from "vitest";
import {
  GOAL_DROPPED_FIELDS,
  GOAL_REPLAY_FIELDS,
  goalRunPayloadForPersist,
  normalizeGoalRunPayload,
} from "./goal-run-payload.js";

/**
 * The ActiveGoal payload contract, at both ends.
 *
 * The write side keeps secrets out of a new row; the read side keeps them out
 * of a replayed run and refuses anything the contract does not name.
 */

/** A first-turn mention body, the widest of the three writer shapes. */
const MENTION_BODY = {
  userId: "u-1",
  orgId: "org-1",
  workspaceId: "ws-1",
  task: "turn 1",
  context: "ctx",
  conversationId: "conv-1",
  channelId: "c-1",
  agentSlug: "helper",
  eventType: "USER_MENTIONED",
  callbackUrl: "http://claw/result",
  progressUrl: "http://claw/progress",
  provider: "claude",
  providerOrder: ["claude"],
  providerOverride: { provider: "claude" },
  providerConfigs: { claude: { apiKey: "sk-PLAINTEXT-SECRET", model: "m" } },
  agentConfig: { replyFormat: "markdown" },
  skills: [{ name: "s" }],
  recordingRefs: [{ attachmentId: "abcdefgh" }],
  fastMode: false,
};

describe("what a new goal row may store", () => {
  it("never stores decrypted provider credentials", async () => {
    const stored = goalRunPayloadForPersist(MENTION_BODY);
    expect(stored).not.toHaveProperty("providerConfigs");
    expect(JSON.stringify(stored)).not.toContain("sk-PLAINTEXT-SECRET");
  });

  it("never stores identity — the row's own columns are the authority", async () => {
    const stored = goalRunPayloadForPersist(MENTION_BODY);
    for (const k of ["userId", "orgId", "workspaceId"]) expect(stored).not.toHaveProperty(k);
  });

  it("stores nothing the replay contract does not name", () => {
    const stored = goalRunPayloadForPersist({ ...MENTION_BODY, somethingNew: 1 });
    expect(stored).not.toHaveProperty("somethingNew");
    for (const k of Object.keys(stored)) expect(GOAL_REPLAY_FIELDS).toContain(k);
  });

  it("keeps what a replay actually needs", () => {
    const stored = goalRunPayloadForPersist(MENTION_BODY);
    expect(stored["task"]).toBe("turn 1");
    expect(stored["eventType"]).toBe("USER_MENTIONED");
    expect(stored["provider"]).toBe("claude");
    expect(stored["progressUrl"]).toContain("/progress");
  });

  it("omits absent fields rather than writing undefined", () => {
    expect(goalRunPayloadForPersist({ task: "t" })).toEqual({ task: "t" });
  });
});

describe("what a stored row may replay", () => {
  it("drops the credential and identity fields, naming each", () => {
    const r = normalizeGoalRunPayload(MENTION_BODY);
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("expected ok");
    expect(r.body).not.toHaveProperty("providerConfigs");
    expect(JSON.stringify(r.body)).not.toContain("sk-PLAINTEXT-SECRET");
    expect(r.dropped).toEqual(
      expect.arrayContaining(["providerConfigs", "userId", "orgId", "workspaceId", "agentConfig", "skills", "recordingRefs"]),
    );
  });

  it("fails closed on a field the contract does not name", () => {
    const r = normalizeGoalRunPayload({ task: "t", someFutureField: 1 });
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("expected a refusal");
    expect(r.unsupported).toEqual(["someFutureField"]);
  });

  it("accepts the messaging writer's four-key shape", () => {
    // surfaces/messaging/inbound.ts stores { channel, agentSlug, userId, orgId }.
    const r = normalizeGoalRunPayload({ channel: "whatsapp", agentSlug: "helper", userId: "u", orgId: "o" });
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("expected ok");
    expect(r.body).toEqual({ channel: "whatsapp", agentSlug: "helper" });
  });

  it("accepts the flow goal card's shape", () => {
    const r = normalizeGoalRunPayload({
      userId: "u", task: "t", conversationId: "c", channelId: "ch",
      agentSlug: "helper", orgId: "o", callbackUrl: "a", progressUrl: "b", fastMode: true,
    });
    expect(r.ok).toBe(true);
  });

  it("treats a missing or malformed payload as empty, not as a refusal", () => {
    for (const v of [null, undefined, "nope", 7, []]) {
      const r = normalizeGoalRunPayload(v);
      expect(r.ok).toBe(true);
    }
  });

  it("the two lists never overlap", () => {
    for (const k of GOAL_REPLAY_FIELDS) expect(GOAL_DROPPED_FIELDS).not.toHaveProperty(k);
  });

  it("round-trips: anything persisted today replays without refusal", () => {
    const r = normalizeGoalRunPayload(goalRunPayloadForPersist(MENTION_BODY));
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("expected ok");
    expect(r.dropped).toEqual([]);
  });
});
