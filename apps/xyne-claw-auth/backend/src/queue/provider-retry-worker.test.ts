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
// Agent "a" of org "o" has a Spaces app; the worker builds the retried run's principal from it.
vi.mock("../db.js", () => ({
  prisma: { agent: { findUnique: vi.fn(async ({ where }: { where: { orgId_slug: { orgId: string; slug: string } } }) =>
    where.orgId_slug.orgId === "o" && where.orgId_slug.slug === "a" ? { spacesAppId: "app-a", orgId: "o", slug: "a" } : null) } },
}));
vi.mock("../acl/identity.js", () => ({
  userPrincipal: async (userId: string, orgId: string) => ({ kind: "user", userId, ids: [userId], orgId }),
  runPrincipal: async (t: { uid: string; sid: string; aslug?: string; appid?: string }) =>
    ({ kind: "run", userId: t.uid, ids: [t.uid], orgId: t.appid === "app-a" && t.aslug === "a" ? "o" : undefined, sessionId: t.sid, agentSlug: t.aslug }),
}));

import { cancelRetryByToken, rerun, retryNowByToken } from "./provider-retry-worker.js";
import { currentPrincipal } from "../acl/principal.js";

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
    expect(await retryNowByToken("tok", ["spaces-user-1", "claw-user-1"])).toBe(true);
    expect(mocks.runFor).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: "c-1", userId: "claw-user-1" }),
      { userId: "claw-user-1", browser: { deviceSignature: "dev.payload.sig", signed: { message: "msg-1" } } },
    );
  });

  it("says it couldn't when the data plane refuses (no or expired approval)", async () => {
    mocks.runFor.mockResolvedValue({ ok: false, status: 400, error: "signature-expired" });
    stored();
    expect(await retryNowByToken("tok", ["claw-user-1"])).toBe(false);
    expect(mocks.runFor.mock.calls[0]?.[1]).toEqual({ userId: "claw-user-1" });
  });
});

describe("the worker's redispatch acts as the retried run", () => {
  beforeEach(() => {
    mocks.store.clear();
    mocks.runFor.mockReset();
  });

  it("an agent-owned automation runs as the agent's own run principal, in the agent's org", async () => {
    let seen: unknown;
    mocks.runFor.mockImplementation(async () => { seen = currentPrincipal(); return { ok: true, sessionId: "s" }; });
    stored({ userId: "agent", eventType: "automation" });
    expect(await retryNowByToken("tok", ["agent"])).toBe(true);
    expect(seen).toMatchObject({ kind: "run", userId: "agent", ids: ["agent"], orgId: "o", agentSlug: "a" });
  });

  it("a person's run runs as that person in the run's org; an agent it can't name doesn't run", async () => {
    let seen: unknown;
    mocks.runFor.mockImplementation(async () => { seen = currentPrincipal(); return { ok: true, sessionId: "s" }; });
    stored();
    expect(await retryNowByToken("tok", ["claw-user-1"])).toBe(true);
    expect(seen).toMatchObject({ kind: "user", userId: "claw-user-1", orgId: "o" });
    mocks.runFor.mockClear();
    stored({ userId: "agent", agentSlug: "gone" });
    expect(await retryNowByToken("tok", ["agent"])).toBe(false);
    expect(mocks.runFor).not.toHaveBeenCalled();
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

describe("a retry token is its run's person's only", () => {
  beforeEach(() => {
    mocks.store.clear();
    mocks.runFor.mockReset();
  });

  it("neither starts nor stops another person's retry, and leaves it running", async () => {
    stored();
    // claw-user-2 is in the same org, claw-user-3 in another: neither is the retried run's person.
    for (const ids of [["claw-user-2"], ["claw-user-3", "spaces-user-3"]]) {
      expect(await retryNowByToken("tok", ids)).toBe(false);
      expect(await cancelRetryByToken("tok", ids)).toBe(false);
    }
    expect(mocks.runFor).not.toHaveBeenCalled();
    expect(mocks.store.has("capacity-retry-cancel:tok")).toBe(false);
  });

  it("stops the person's own retry", async () => {
    stored();
    expect(await cancelRetryByToken("tok", ["claw-user-1"])).toBe(true);
    expect(mocks.store.has("capacity-retry-cancel:tok")).toBe(true);
  });
});
