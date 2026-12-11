import { beforeEach, describe, expect, it, vi } from "vitest";

const buildChannelRun = vi.fn(async (_input: Record<string, unknown>) => ({
  body: { task: "hi", channelDelivery: { channel: "whatsapp-cloud" } },
  sessionContext: { conversationId: "conv-1", channelDelivery: { channel: "whatsapp-cloud" } },
}));
const postChannelRun = vi.fn(async (_run: unknown) => "sess-new");
const claimOrQueue = vi.fn(
  async (_input: Record<string, unknown>) =>
    ({ kind: "run", slotToken: "tok-1" }) as { kind: "run"; slotToken: string } | { kind: "queued"; accepted: boolean; interrupted: boolean; notice: string },
);
const attachSlotSession = vi.fn(async (..._args: unknown[]) => undefined);
const releaseSlot = vi.fn(async (..._args: unknown[]) => undefined);
const drainNextQueued = vi.fn(async (..._args: unknown[]) => undefined);
const enqueueOutbound = vi.fn(async (..._args: unknown[]) => undefined);
const typingFinished = vi.fn(async (..._args: unknown[]) => false);

vi.mock("../../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../../lib/conversation-gate.js", () => ({ claimOrQueue }));
vi.mock("../../lib/message-queue.js", () => ({ attachSlotSession, releaseSlot }));
vi.mock("./dispatch.js", () => ({ buildChannelRun, postChannelRun }));
vi.mock("./delivery.js", () => ({ enqueueOutbound, typingFinished }));
vi.mock("../../routes/webhook.js", () => ({ drainNextQueued }));

const { dispatchOrQueueChannelRun, notifyChannelRunLocked, LOCKED_NOTICE } = await import("./busy.js");

const target = { channel: "whatsapp-cloud", connectedSurfaceId: "acc", accountKey: "k", chatId: "919", senderId: "919", isGroup: false };
const input = {
  agent: { id: "a1", slug: "xyne", orgId: "org-1", config: null },
  userId: "user-1",
  task: "hi",
  conversationId: "conv-1",
  eventType: "DIRECT_MESSAGE",
  idempotencyKey: "whatsapp-cloud:acc:m1",
  target,
} as never;

beforeEach(() => {
  for (const m of [buildChannelRun, postChannelRun, claimOrQueue, attachSlotSession, releaseSlot, drainNextQueued, enqueueOutbound, typingFinished]) m.mockClear();
});

describe("dispatchOrQueueChannelRun", () => {
  it("dispatches and records the session on the slot when the chat is free", async () => {
    await expect(dispatchOrQueueChannelRun(input)).resolves.toEqual({ kind: "dispatched", sessionId: "sess-new" });
    expect(attachSlotSession).toHaveBeenCalledWith("conv-1", "xyne", "sess-new");
  });

  it("queues the full request so the replay keeps the chat's delivery", async () => {
    claimOrQueue.mockResolvedValueOnce({ kind: "queued", accepted: true, interrupted: true, notice: "wrap up" });
    await expect(dispatchOrQueueChannelRun(input)).resolves.toEqual({ kind: "queued", accepted: true, notice: "wrap up" });
    expect(postChannelRun).not.toHaveBeenCalled();
    expect(claimOrQueue.mock.calls[0]?.[0]).toMatchObject({
      place: "chat",
      message: {
        eventId: "whatsapp-cloud:acc:m1",
        conversationId: "conv-1",
        agentSlug: "xyne",
        dispatchPayload: { channelDelivery: { channel: "whatsapp-cloud" } },
        sessionContext: { channelDelivery: { channel: "whatsapp-cloud" } },
      },
    });
  });

  it("hands the slot on when the dispatch itself fails", async () => {
    postChannelRun.mockRejectedValueOnce(new Error("HTTP 500"));
    await expect(dispatchOrQueueChannelRun(input)).rejects.toThrow("HTTP 500");
    expect(drainNextQueued).toHaveBeenCalledWith("conv-1", "xyne", "tok-1");
  });

  it("queues no second copy of identity inside the replayed payload", async () => {
    // The run body legitimately carries identity for the LIVE path
    // (postChannelRun reads body.userId), so the strip happens where the record
    // is written. The record's own top-level userId/orgId stay the authority.
    buildChannelRun.mockResolvedValueOnce({
      body: {
        task: "hi",
        userId: "body-impostor",
        orgId: "org-IMPOSTOR",
        workspaceId: "ws-IMPOSTOR",
        channelDelivery: { channel: "whatsapp-cloud" },
      },
      sessionContext: { conversationId: "conv-1", channelDelivery: { channel: "whatsapp-cloud" } },
    } as never);
    claimOrQueue.mockResolvedValueOnce({ kind: "queued", accepted: true, interrupted: false, notice: "q" } as never);
    await dispatchOrQueueChannelRun(input);
    const message = (claimOrQueue.mock.calls[0]?.[0] as { message: Record<string, unknown> }).message;
    const blob = message["dispatchPayload"] as Record<string, unknown>;
    for (const f of ["userId", "orgId", "workspaceId"]) expect(blob[f]).toBeUndefined();
    // what the replay still needs survives
    expect(blob["task"]).toBe("hi");
    expect(blob["channelDelivery"]).toMatchObject({ channel: "whatsapp-cloud" });
    // and the record's own identity is intact
    expect(message["userId"]).toBe("user-1");
    expect(message["orgId"]).toBe("org-1");
  });

  it("queues no decrypted provider credential — the D1 decision", async () => {
    // buildChannelRun resolves real credentials for the LIVE dispatch
    // (postChannelRun sends them). The RECORD must not keep them: the queue
    // list has no TTL, so a stored credential sits in Redis as long as it does.
    buildChannelRun.mockResolvedValueOnce({
      body: {
        task: "hi",
        provider: "claude",
        providerOrder: ["claude"],
        providerConfigs: { claude: { apiKey: "sk-RESOLVED-AT-DISPATCH" } },
        agentConfig: { channel: "whatsapp-cloud" },
        channelDelivery: { channel: "whatsapp-cloud" },
      },
      sessionContext: { conversationId: "conv-1", channelDelivery: { channel: "whatsapp-cloud" } },
    } as never);
    claimOrQueue.mockResolvedValueOnce({ kind: "queued", accepted: true, interrupted: false, notice: "q" } as never);
    await dispatchOrQueueChannelRun(input);
    const message = (claimOrQueue.mock.calls[0]?.[0] as { message: Record<string, unknown> }).message;
    const blob = message["dispatchPayload"] as Record<string, unknown>;
    expect(blob["providerConfigs"]).toBeUndefined();
    expect(JSON.stringify(message)).not.toContain("sk-RESOLVED-AT-DISPATCH");
    // Selection survives, so the drain re-resolves the same provider; and the
    // channel-specific agentConfig survives, because the run layer cannot
    // rebuild that from the agent row.
    expect(blob["provider"]).toBe("claude");
    expect(blob["providerOrder"]).toEqual(["claude"]);
    expect(blob["agentConfig"]).toMatchObject({ channel: "whatsapp-cloud" });
  });

  it("drops a field the replay contract does not know, rather than storing it", async () => {
    // The write side is permissive by design (an unrelated dispatch field must
    // not fail a person's message); the READ side is where an unknown key is an
    // error. This pins that the write side really is an allowlist.
    buildChannelRun.mockResolvedValueOnce({
      body: { task: "hi", somethingNobodyVouchedFor: true, channelDelivery: { channel: "whatsapp-cloud" } },
      sessionContext: { conversationId: "conv-1", channelDelivery: { channel: "whatsapp-cloud" } },
    } as never);
    claimOrQueue.mockResolvedValueOnce({ kind: "queued", accepted: true, interrupted: false, notice: "q" } as never);
    await dispatchOrQueueChannelRun(input);
    const message = (claimOrQueue.mock.calls[0]?.[0] as { message: Record<string, unknown> }).message;
    expect((message["dispatchPayload"] as Record<string, unknown>)["somethingNobodyVouchedFor"]).toBeUndefined();
  });
});

describe("notifyChannelRunLocked", () => {
  it("answers the message instead of dropping it, leaving typing on while another run works", async () => {
    await notifyChannelRunLocked(target as never);
    expect(enqueueOutbound).toHaveBeenCalledWith("acc", expect.objectContaining({ kind: "result", chatId: "919", result: LOCKED_NOTICE, stopTyping: false }));
  });
});
