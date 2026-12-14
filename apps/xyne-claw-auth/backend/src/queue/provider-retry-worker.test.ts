import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  store: new Map<string, string>(),
  runFor: vi.fn(),
}));

vi.mock("bullmq", () => ({ Queue: class {}, Worker: class {} }));
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      get: async (k: string) => mocks.store.get(k) ?? null,
      set: async (k: string, v: string) => {
        mocks.store.set(k, v);
        return "OK";
      },
    }),
  },
}));
vi.mock("../config.js", () => ({ CONFIG: { internalUrl: "http://claw-auth", xyneClawUrl: "http://claw" } }));
vi.mock("../repositories/index.js", () => ({ agentRepository: {} }));
vi.mock("xyne-claw-shared", () => ({ buildCapacityRetryFlow: vi.fn() }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../lib/spaces-bot.js", () => ({ getAgentBotAuth: vi.fn(), spacesBotUrl: vi.fn() }));
vi.mock("../lib/run-control.js", () => ({ runFor: mocks.runFor }));
vi.mock("../lib/service-assertion.js", () => ({ serviceAuthHeaders: () => ({}) }));

import { rerun, retryNowByToken } from "./provider-retry-worker.js";

const redispatch = { userId: "claw-user-1", task: "hi", agentSlug: "a", orgId: "o", conversationId: "c-1", channelId: "ch" };
function stored(extra: Record<string, unknown> = {}): void {
  mocks.store.set(
    "capacity-retry-ctx:tok",
    JSON.stringify({ retryToken: "tok", provider: "spaces", automation: false, redispatch: { ...redispatch, ...extra } }),
  );
}

describe("Retry now", () => {
  beforeEach(() => {
    mocks.store.clear();
    mocks.runFor.mockReset();
  });

  it("starts the run again with the user's device signature from the original run", async () => {
    mocks.runFor.mockResolvedValue({ ok: true, sessionId: "s" });
    stored({ runApproval: "dev.payload.sig", message: "msg-1" });
    expect(await retryNowByToken("tok")).toBe(true);
    expect(mocks.runFor).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: "c-1", userId: "claw-user-1" }),
      { userId: "claw-user-1", browser: { deviceSignature: "dev.payload.sig", signed: { message: "msg-1" } } },
    );
  });

  it("says it couldn't when the data plane refuses (no or expired approval)", async () => {
    mocks.runFor.mockResolvedValue({ ok: false, status: 400, error: "signature-expired" });
    stored();
    expect(await retryNowByToken("tok")).toBe(false);
    expect(mocks.runFor.mock.calls[0]?.[1]).toEqual({ userId: "claw-user-1" });
  });
});

describe("rerun", () => {
  beforeEach(() => mocks.runFor.mockReset());

  it("starts the card's run with the signature the browser just made, for the message it names", async () => {
    mocks.runFor.mockResolvedValue({ ok: true, sessionId: "s" });
    await rerun({ ...redispatch, message: "msg-1", runApproval: "old.sig.x" }, "dev.payload.sig");
    expect(mocks.runFor.mock.calls[0]?.[1]).toEqual({
      userId: "claw-user-1",
      browser: { deviceSignature: "dev.payload.sig", signed: { message: "msg-1" } },
    });
  });
});
