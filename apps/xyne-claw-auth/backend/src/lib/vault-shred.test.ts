import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationKeyDeletion } from "@prisma/client";

const m = vi.hoisted(() => ({
  notes: [] as ConversationKeyDeletion[],
  chatLeft: false,
  scopes: [] as unknown[],
  answer: 200,
}));
vi.mock("../config.js", () => ({ CONFIG: { clawEncryptionUrl: "http://vault.local" } }));
vi.mock("../db.js", () => ({
  prisma: {
    chatMessage: {
      findMany: async () => [{ agentSlug: "ask-ai" }, { agentSlug: "writer" }],
      findFirst: async () => (m.chatLeft ? { id: "m-1" } : null),
    },
    conversationKeyDeletion: {
      upsert: async ({ create }: { create: ConversationKeyDeletion }) => {
        const note = { ...create, id: `n-${m.notes.length}`, attempts: 0, createdAt: new Date() };
        m.notes.push(note);
        return note;
      },
      findMany: async ({ where }: { where: { nextTryAt: { lte: Date } } }) => m.notes.filter((n) => n.nextTryAt <= where.nextTryAt.lte),
      deleteMany: async ({ where }: { where: { id: string } }) => void (m.notes = m.notes.filter((n) => n.id !== where.id)),
      updateMany: async ({ where, data }: { where: { id: string }; data: { nextTryAt: Date } }) => {
        for (const n of m.notes) if (n.id === where.id) Object.assign(n, { attempts: n.attempts + 1, nextTryAt: data.nextTryAt });
      },
    },
  },
}));
vi.mock("../repositories/agentRepository.js", () => ({
  agentRepository: { findBySlugVisibleTo: async (slug: string) => (slug === "gone" ? null : { id: `agent-${slug}`, orgId: "org-1" }) },
}));
vi.mock("../acl/identity.js", () => ({
  servicePrincipal: (name: string) => ({ kind: "service", name }),
  userPrincipal: async (userId: string, orgId: string) => ({ kind: "user", userId, ids: [userId], orgId }),
}));
vi.mock("./encryption-scope-token.js", () => ({
  ENCRYPTION_SCOPE_TOKEN_HEADER: "x-claw-scope-token",
  runEncryptionScopeToken: (scope: unknown) => (m.scopes.push(scope), "scope-jwt"),
}));
vi.mock("./service-assertion.js", () => ({ serviceAuthHeaders: () => ({}) }));
vi.mock("./safe-fetch.js", () => ({ internalFetch: vi.fn(async () => new Response("{}", { status: m.answer })) }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

const { conversationAgents, deleteNotedKey, noteKeyDeletions } = await import("./vault-shred.js");
const { deleteDueKeys } = await import("../queue/key-deletion-sweeper.js");

describe("the keys of a deleted conversation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(m, { notes: [], chatLeft: false, scopes: [], answer: 200 });
  });
  const note = async () => noteKeyDeletions("u1", "org-1", "chat-1", [...(await conversationAgents(["u1"], "chat-1")), "gone"]);

  it("go for each agent that answered in it, under that agent's scope", async () => {
    const notes = await note();
    expect(m.notes).toHaveLength(2);
    await Promise.all(notes.map(deleteNotedKey));
    expect(m.scopes).toEqual([
      expect.objectContaining({ orgId: "org-1", userId: "u1", agentId: "agent-ask-ai", conversationId: "chat-1" }),
      expect.objectContaining({ agentId: "agent-writer", conversationId: "chat-1" }),
    ]);
    expect(m.notes).toEqual([]);
  });

  it("are tried again until the vault has deleted them, each time later", async () => {
    m.answer = 503;
    await Promise.all((await note()).map(deleteNotedKey));
    await deleteDueKeys();
    expect(m.scopes).toHaveLength(2);
    vi.advanceTimersByTime(60_000);
    await deleteDueKeys();
    expect(m.notes.map((n) => n.attempts)).toEqual([2, 2]);
    vi.advanceTimersByTime(60_000);
    await deleteDueKeys();
    expect(m.scopes).toHaveLength(4);
    m.answer = 200;
    vi.advanceTimersByTime(60_000);
    await deleteDueKeys();
    expect(m.notes).toEqual([]);
  });

  it("stay while the person's chat is still there", async () => {
    m.chatLeft = true;
    await Promise.all((await note()).map(deleteNotedKey));
    expect(m.scopes).toEqual([]);
    expect(m.notes).toEqual([]);
  });
});
