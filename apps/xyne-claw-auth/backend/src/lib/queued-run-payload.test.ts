import { describe, expect, it } from "vitest";
import {
  QUEUED_DROPPED_FIELDS,
  QUEUED_REPLAY_FIELDS,
  normalizeQueuedRunPayload,
  queuedRunPayloadForPersist,
} from "./queued-run-payload.js";

/**
 * The Redis queue-record payload contract, at both ends.
 *
 * The write side keeps credentials out of a new record; the read side keeps
 * them out of a replayed run and refuses anything the contract does not name.
 *
 * The two writer shapes below are transcribed from the real builders, so a
 * writer that gains a field makes the "every field is accounted for" tests fail
 * here rather than failing a drain in production.
 */

/** The twin tag's dispatch body (surfaces/spaces/mention-dispatch.ts). */
const TWIN_BODY = {
  userId: "u-1",
  orgId: "org-1",
  task: "do the thing",
  conversationId: "conv-1",
  agentSlug: "digital-twin",
  eventType: "USER_MENTIONED",
  traceId: "trace-1",
  callbackUrl: "http://claw/result",
  progressUrl: "http://claw/progress",
  channelId: "c-1",
  senderName: "Someone",
  channelName: "general",
  projectId: "p-1",
  projectName: "Proj",
  context: "ctx",
  skills: [{ name: "s", content: "c" }],
  provider: "claude",
  providerOrder: ["claude", "codex"],
  subagentProviderMode: "inherit",
  providerConfigs: { claude: { apiKey: "sk-SECRET" } },
  providerOverride: { provider: "claude" },
  attachments: [{ fileName: "a.txt" }],
  recordingRefs: ["rec-1"],
  agentConfig: { a: 1 },
  fastMode: false,
  compactBeforeRun: true,
  mode: "plan",
};

/** The messaging channel run's body (surfaces/messaging/dispatch.ts). */
const CHANNEL_BODY = {
  userId: "u-1",
  orgId: "org-1",
  task: "hi",
  conversationId: "conv-2",
  agentSlug: "xyne",
  eventType: "DIRECT_MESSAGE",
  triggerSource: "whatsapp-cloud",
  idempotencyKey: "whatsapp-cloud:acc:m1",
  progressUrl: "http://claw/progress",
  channelId: "919",
  channelDelivery: { channel: "whatsapp-cloud", chatId: "919" },
  provider: "claude",
  providerOrder: ["claude"],
  providerConfigs: { claude: { apiKey: "sk-SECRET" } },
  attachments: [],
  compactBeforeRun: false,
  providerOverride: { provider: "claude" },
  additionalInstructions: "be brief",
  subagentProviderMode: "inherit",
  optimizations: { x: true },
  agentConfig: { channel: "whatsapp-cloud" },
};

describe("the write side stores only what a drain may replay", () => {
  it.each([
    ["twin", TWIN_BODY],
    ["channel", CHANNEL_BODY],
  ])("keeps no decrypted provider credential from the %s writer", (_name, body) => {
    const stored = queuedRunPayloadForPersist(body as Record<string, unknown>);
    expect(stored["providerConfigs"]).toBeUndefined();
    expect(JSON.stringify(stored)).not.toContain("sk-SECRET");
  });

  it.each([
    ["twin", TWIN_BODY],
    ["channel", CHANNEL_BODY],
  ])("keeps no identity from the %s writer", (_name, body) => {
    const stored = queuedRunPayloadForPersist(body as Record<string, unknown>);
    for (const f of ["userId", "orgId", "workspaceId", "userName", "userEmail", "senderId", "spacesUserId"]) {
      expect(stored[f]).toBeUndefined();
    }
  });

  it("keeps the provider SELECTION, which is a name rather than a secret", () => {
    const stored = queuedRunPayloadForPersist(TWIN_BODY as Record<string, unknown>);
    expect(stored["provider"]).toBe("claude");
    expect(stored["providerOrder"]).toEqual(["claude", "codex"]);
    expect(stored["providerOverride"]).toEqual({ provider: "claude" });
  });

  it("keeps the channel writer's own fields, which no other surface sends", () => {
    const stored = queuedRunPayloadForPersist(CHANNEL_BODY as Record<string, unknown>);
    expect(stored["channelDelivery"]).toMatchObject({ channel: "whatsapp-cloud" });
    expect(stored["triggerSource"]).toBe("whatsapp-cloud");
    expect(stored["agentConfig"]).toMatchObject({ channel: "whatsapp-cloud" });
  });

  it("keeps what a replay cannot run without", () => {
    const stored = queuedRunPayloadForPersist(TWIN_BODY as Record<string, unknown>);
    for (const f of ["task", "conversationId", "agentSlug", "eventType", "callbackUrl", "progressUrl"]) {
      expect(stored[f]).toBeDefined();
    }
  });

  it("does not persist a field the contract does not name", () => {
    // Permissive on WRITE by design: an unrelated dispatch field must not fail a
    // person's message. The read side is where an unknown key is an error.
    const stored = queuedRunPayloadForPersist({ task: "t", somethingNobodyVouchedFor: true });
    expect(stored["somethingNobodyVouchedFor"]).toBeUndefined();
    expect(stored["task"]).toBe("t");
  });
});

describe("the read side refuses what it cannot vouch for", () => {
  it("fails closed on a key in neither list", () => {
    const r = normalizeQueuedRunPayload({ task: "t", somethingNobodyVouchedFor: true });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.unsupported).toEqual(["somethingNobodyVouchedFor"]);
  });

  it("names every unsupported key, so one fix is enough", () => {
    const r = normalizeQueuedRunPayload({ task: "t", alpha: 1, omega: 2 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect([...r.unsupported].sort()).toEqual(["alpha", "omega"]);
  });

  it("drops a legacy record's stored credentials rather than refusing the record", () => {
    // Records already in Redis carry them, and the queue list has no TTL to age
    // them out. Refusing would wedge every one of those messages; dropping
    // replays them safely and the run layer re-resolves.
    const r = normalizeQueuedRunPayload(TWIN_BODY);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.body["providerConfigs"]).toBeUndefined();
      expect(JSON.stringify(r.body)).not.toContain("sk-SECRET");
      expect(r.dropped).toContain("providerConfigs");
    }
  });

  it("drops a legacy record's stored identity the same way", () => {
    const r = normalizeQueuedRunPayload(TWIN_BODY);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.body["userId"]).toBeUndefined();
      expect(r.body["orgId"]).toBeUndefined();
      expect(r.dropped).toEqual(expect.arrayContaining(["userId", "orgId"]));
    }
  });

  it("says what it took out, so a drain log shows the reason", () => {
    const r = normalizeQueuedRunPayload(TWIN_BODY);
    if (r.ok) for (const d of r.dropped) expect(QUEUED_DROPPED_FIELDS[d]).toBeTruthy();
  });

  it.each([
    ["twin", TWIN_BODY],
    ["channel", CHANNEL_BODY],
  ])("accepts every field the %s writer actually sends", (_name, body) => {
    // The load-bearing compatibility test: a field in neither list fails the
    // drain closed, so both real writer shapes must round-trip.
    const r = normalizeQueuedRunPayload(body);
    expect(r.ok).toBe(true);
  });

  it("round-trips what the write side stored", () => {
    const stored = queuedRunPayloadForPersist(TWIN_BODY as Record<string, unknown>);
    const r = normalizeQueuedRunPayload(stored);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.dropped).toHaveLength(0);
      expect(r.body).toEqual(stored);
    }
  });

  it.each([null, undefined, "a string", 42, ["an", "array"]])("treats %s as an empty payload", (bad) => {
    const r = normalizeQueuedRunPayload(bad);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.body).toEqual({});
  });
});

describe("the two lists stay disjoint and complete", () => {
  it("names no field in both lists", () => {
    const both = QUEUED_REPLAY_FIELDS.filter((f) => f in QUEUED_DROPPED_FIELDS);
    expect(both).toEqual([]);
  });

  it("accounts for every field both writers send", () => {
    const unaccounted = [...Object.keys(TWIN_BODY), ...Object.keys(CHANNEL_BODY)].filter(
      (f) => !QUEUED_REPLAY_FIELDS.includes(f) && !(f in QUEUED_DROPPED_FIELDS),
    );
    expect(unaccounted).toEqual([]);
  });

  it("drops the three things that must never be replayed", () => {
    for (const f of ["providerConfigs", "sessionToken", "userId"]) {
      expect(QUEUED_DROPPED_FIELDS[f]).toBeTruthy();
      expect(QUEUED_REPLAY_FIELDS).not.toContain(f);
    }
  });
});
