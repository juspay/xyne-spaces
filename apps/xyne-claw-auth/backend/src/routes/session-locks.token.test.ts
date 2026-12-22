/**
 * A lock call from a real run token to Redis: a token with the claims start-run.ts gives it (start-run.conversation.test.ts), the run gate
 * (requireAgentRun), the guard and the database rules (acl/backstop.ts), none of them stubbed.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { memoryDb } from "../acl/memory-db.testkit.js";

const m = vi.hoisted(() => ({ config: {} as Record<string, unknown>, locks: new Map<string, string>(), db: undefined as unknown }));
m.config["sessionSigningKey"] = randomBytes(32);
m.config["legacySessionSigningKey"] = randomBytes(32);

const ACTIVE = { status: "ACTIVE" };
const db = memoryDb({
  User: [{ id: "user-a", orgId: "org-1", org: ACTIVE }, { id: "user-b", orgId: "org-1", org: ACTIVE }],
  Organization: [{ id: "org-1", status: "ACTIVE" }],
  OrgMember: [],
  Agent: [],
  AgentRun: [],
  Conversation: [],
});
m.db = db.client;

vi.mock("../config.js", () => ({ CONFIG: m.config }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../db.js", () => ({ get prisma() { return m.db; } }));
vi.mock("../lib/service-assertion.js", () => ({ authenticateCaller: vi.fn(async () => "xyne-claw") }));
vi.mock("../lib/users-jit.js", () => ({ userIdAliasesFor: async (id: string) => [id], ensureUserExists: vi.fn(), resolveClawUserIdForSpacesIdentity: vi.fn() }));
vi.mock("../lib/conversation-access.js", () => ({ baseConversationId: (id: string) => id.split("__branch__")[0], checkConversationAccess: vi.fn(async () => "denied") }));
vi.mock("../redis.js", () => ({
  redisService: { getConnection: () => ({ set: async (k: string, v: string) => (m.locks.has(k) ? null : (m.locks.set(k, v), "OK")) }) },
}));

const { sessionLocksRouter } = await import("./session-locks.js");
const { mintSessionToken, refreshRunToken } = await import("../lib/session-tokens.js");

const token = (over: Partial<Parameters<typeof mintSessionToken>[0]> = {}) =>
  mintSessionToken({ sessionId: "run-1", userId: "user-a", agentSlug: "helper", ttlSeconds: 6 * 3600, ...over });

async function lock(sessionToken: string, key: string): Promise<number> {
  const server = createServer(express().use(express.json()).use(sessionLocksRouter));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/lock/${key}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-session-token": sessionToken },
      body: JSON.stringify({ holder: "pod-1", ttlMs: 90_000 }),
    });
    return res.status;
  } finally {
    server.close();
  }
}

const rows = (model: string) => (db.tables[model] ??= []);

beforeEach(() => {
  m.locks.clear();
  rows("Conversation").length = 0;
  rows("AgentRun").length = 0;
});

describe("a session lock, from the run's token", () => {
  it("is the token's own conversation, also once the token was refreshed", async () => {
    const first = token({ sessionConversationId: "chat-0001" });
    const refreshed = refreshRunToken(first, "run-1");
    if (!("token" in refreshed)) throw new Error(refreshed.refused);
    for (const t of [first, refreshed.token]) {
      m.locks.clear();
      expect(await lock(t, "chat-0001_helper")).toBe(200);
      expect(await lock(t, "chat-0002_helper")).toBe(404);
    }
  });

  it("gives a callee a new conversation of its own, and nobody else after", async () => {
    const key = `a2a_${randomUUID()}_helper`;
    expect(await lock(token(), key)).toBe(200);
    expect(rows("Conversation")).toMatchObject([{ ownerUserId: "user-a", orgId: "org-1", kind: "a2a" }]);
    expect(await lock(token({ userId: "user-b" }), key)).toBe(404);
  });

  it("lets an agent's own run call an agent with no Spaces app, in the run's org", async () => {
    const callee = token({ userId: "agent" });
    const key = `a2a_${randomUUID()}_helper`;
    // No such run: no org to act in.
    expect(await lock(callee, key)).toBe(404);
    rows("AgentRun").push({ sessionId: "run-1", userId: "agent", orgId: "org-1", agentSlug: "caller", workspaceId: null });
    expect(await lock(callee, key)).toBe(200);
    expect(rows("Conversation")).toMatchObject([{ ownerUserId: "agent", orgId: "org-1", agentSlug: "helper" }]);
    // Its follow-up resumes it; another agent's callee can't.
    m.locks.clear();
    expect(await lock(callee, key)).toBe(200);
    expect(await lock(token({ userId: "agent", agentSlug: "other" }), key.replace("_helper", "_other"))).toBe(404);
  });
});
