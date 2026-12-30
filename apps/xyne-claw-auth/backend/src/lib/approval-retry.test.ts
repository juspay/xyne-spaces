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

vi.mock("../config.js", async () => ({ CONFIG: { sessionSigningKey: (await import("node:crypto")).randomBytes(32) } }));

import { keepApprovalRetry, returnApprovalRetry, runApprovalNotice, takeApprovalRetry } from "./approval-retry.js";
import type { SessionContext } from "./session-context.js";

const mention = { userId: "claw-user-1", task: "hi", agentSlug: "a", orgId: "o", conversationId: "c-1", channelId: "ch", message: "msg-1" };

describe("approval retry", () => {
  beforeEach(() => store.clear());

  it("reads only what it kept, under the token it was kept for", async () => {
    const [token, other] = [await keepApprovalRetry(mention), await keepApprovalRetry(mention)];
    store.set(`sealed:approval-retry:${other}`, store.get(`sealed:approval-retry:${token}`)!);
    store.set("sealed:approval-retry:plain", JSON.stringify({ retry: mention }));
    expect(await takeApprovalRetry(other, ["claw-user-1"])).toBeUndefined();
    expect(await takeApprovalRetry("plain", ["claw-user-1"])).toBeUndefined();
    expect(await takeApprovalRetry(token, ["claw-user-1"])).toEqual({ retry: mention });
  });

  it("hands the kept mention to its sender once", async () => {
    const token = await keepApprovalRetry(mention);
    expect(await takeApprovalRetry(token, ["claw-user-1"])).toEqual({ retry: mention });
    expect(await takeApprovalRetry(token, ["claw-user-1"])).toBeUndefined();
  });

  it("never to someone else, and leaves it for the sender", async () => {
    const token = await keepApprovalRetry(mention);
    expect(await takeApprovalRetry(token, ["claw-user-2", "spaces-user-2"])).toBeUndefined();
    expect(await takeApprovalRetry(token, ["claw-user-1"])).toEqual({ retry: mention });
  });

  it("matches the sender by any of their ids", async () => {
    const token = await keepApprovalRetry(mention);
    expect(await takeApprovalRetry(token, ["spaces-user-1", "claw-user-1"])).toEqual({ retry: mention });
  });

  it("can be put back when the run couldn't start", async () => {
    const context = { senderId: "claw-user-1", channelId: "ch", conversationId: "c-1" } as unknown as SessionContext;
    const token = await keepApprovalRetry(mention, context);
    const taken = await takeApprovalRetry(token, ["claw-user-1"]);
    await returnApprovalRetry(token, taken!);
    expect(await takeApprovalRetry(token, ["claw-user-1"])).toEqual({ retry: mention, context });
  });
});

describe("runApprovalNotice", () => {
  const settingsUrl = "https://claw.example/v3/settings";

  it("asks someone with a passkey only to approve the run", () => {
    expect(runApprovalNotice({ passkey: true, retry: true, settingsUrl })).toBe("Approve this run from your browser and I'll pick up your message.");
    expect(runApprovalNotice({ passkey: true, retry: false, settingsUrl })).toMatch(/^Approve this run from your browser/);
  });

  it("asks someone without a passkey to set one up", () => {
    expect(runApprovalNotice({ passkey: false, retry: true, settingsUrl })).toMatch(/^A passkey is required/);
    expect(runApprovalNotice({ passkey: false, retry: false, settingsUrl })).toContain(settingsUrl);
  });
});
