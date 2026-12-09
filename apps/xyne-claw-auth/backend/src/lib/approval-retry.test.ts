import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => new Map<string, string>());

vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      get: async (k: string) => store.get(k) ?? null,
      set: async (k: string, v: string) => {
        store.set(k, v);
        return "OK";
      },
      del: async (k: string) => (store.delete(k) ? 1 : 0),
    }),
  },
}));

import { keepApprovalRetry, returnApprovalRetry, takeApprovalRetry } from "./approval-retry.js";
import type { SessionContext } from "./session-context.js";

const mention = { userId: "claw-user-1", task: "hi", agentSlug: "a", orgId: "o", conversationId: "c-1", channelId: "ch" };

describe("approval retry", () => {
  beforeEach(() => store.clear());

  it("hands the kept mention to its sender once", async () => {
    const token = await keepApprovalRetry(mention);
    expect(await takeApprovalRetry(token, "claw-user-1")).toEqual({ retry: mention });
    expect(await takeApprovalRetry(token, "claw-user-1")).toBeUndefined();
  });

  it("never to someone else, and leaves it for the sender", async () => {
    const token = await keepApprovalRetry(mention);
    expect(await takeApprovalRetry(token, "claw-user-2")).toBeUndefined();
    expect(await takeApprovalRetry(token, "claw-user-1")).toEqual({ retry: mention });
  });

  it("can be put back when the run couldn't start", async () => {
    const context = { senderId: "claw-user-1", channelId: "ch", conversationId: "c-1" } as unknown as SessionContext;
    const token = await keepApprovalRetry(mention, context);
    const taken = await takeApprovalRetry(token, "claw-user-1");
    await returnApprovalRetry(token, taken!);
    expect(await takeApprovalRetry(token, "claw-user-1")).toEqual({ retry: mention, context });
  });
});
