import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  rows: [] as Array<{ conversationId: string; createdByUserId: string }>,
  verdicts: {} as Record<string, "ok" | "denied" | "unknown">,
  findManyArgs: null as unknown,
  grants: [] as readonly object[],
}));

vi.mock("../db.js", () => ({
  prisma: {
    conversationArtifact: {
      findMany: vi.fn(async (args: unknown) => {
        state.findManyArgs = args;
        return state.rows;
      }),
    },
  },
}));

vi.mock("../lib/conversation-access.js", () => ({
  checkConversationAccess: vi.fn(async (conversationId: string) => state.verdicts[conversationId] ?? "unknown"),
}));

vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
}));

const { resolveSandboxAccess: resolve } = await import("./sandbox-access.js");
const { grantsFor, runAs } = await import("../acl/principal.js");

type Person = { kind: "user"; userId: string; ids: string[]; orgId: string };
const person = (userId: string, orgId = "org-1", ids: string[] = [userId]): Person => ({ kind: "user", userId, ids, orgId });

/** Resolve as `who`, inside their request; also returns the grant the lookup opened. */
async function resolveSandboxAccess(sandboxId: string, who: string | Person, spacesUserId?: string) {
  const p = typeof who === "string" ? person(who) : who;
  return runAs(p, async () => {
    const out = await resolve(sandboxId, p, spacesUserId);
    state.grants = grantsFor("ConversationArtifact");
    return out;
  });
}

describe("resolveSandboxAccess", () => {
  beforeEach(() => {
    state.rows = [];
    state.verdicts = {};
    state.findManyArgs = null;
  });

  it("denies a malformed sandbox id without touching the database", async () => {
    expect(await resolveSandboxAccess("../etc", "u1")).toEqual({ allow: false, reason: "invalid-sandbox" });
    expect(await resolveSandboxAccess("", "u1")).toEqual({ allow: false, reason: "invalid-sandbox" });
    expect(state.findManyArgs).toBeNull();
  });

  it("denies a sandbox that was never posted to any conversation", async () => {
    expect(await resolveSandboxAccess("agent-workspace-browser-abc12", "u1")).toEqual({
      allow: false,
      reason: "unknown-sandbox",
    });
    expect(state.findManyArgs).toMatchObject({ where: { refService: "CLAW", refId: "agent-workspace-browser-abc12" } });
  });

  it("allows the user whose run created the sandbox", async () => {
    state.rows = [{ conversationId: "c1", createdByUserId: "u1" }];
    expect(await resolveSandboxAccess("sbx-1", "u1")).toEqual({ allow: true, reason: "owner" });
  });

  it("allows a member of a conversation the sandbox was posted in", async () => {
    state.rows = [
      { conversationId: "c1", createdByUserId: "owner" },
      { conversationId: "c2", createdByUserId: "owner" },
    ];
    state.verdicts = { c1: "denied", c2: "ok" };
    expect(await resolveSandboxAccess("sbx-1", "u2")).toEqual({ allow: true, reason: "conversation" });
  });

  it("fails closed when Spaces cannot confirm conversation access", async () => {
    state.rows = [{ conversationId: "c1", createdByUserId: "owner" }];
    state.verdicts = { c1: "unknown" };
    expect(await resolveSandboxAccess("sbx-1", "u2")).toEqual({ allow: false, reason: "denied" });
  });
});

describe("resolveSandboxAccess across people and orgs", () => {
  beforeEach(() => {
    state.rows = [{ conversationId: "c1", createdByUserId: "user-a" }];
    state.verdicts = {};
  });

  it("knows the owner by any of their ids", async () => {
    expect(await resolveSandboxAccess("sbx-1", person("spaces-a", "org-1", ["spaces-a", "user-a"]))).toEqual({ allow: true, reason: "owner" });
  });

  it("refuses a same-org person who is not in the sandbox's conversation", async () => {
    state.verdicts = { c1: "denied" };
    expect(await resolveSandboxAccess("sbx-1", "user-b")).toEqual({ allow: false, reason: "denied" });
  });

  it("opens the sandbox's rows in the caller's own org only", async () => {
    await resolveSandboxAccess("sbx-1", person("user-c", "org-2"));
    expect(state.grants).toEqual([{ refService: "CLAW", refId: "sbx-1", orgId: "org-2" }]);
  });
});
