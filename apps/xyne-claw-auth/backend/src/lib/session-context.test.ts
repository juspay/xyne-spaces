/**
 * The conversation-index fallback is the one lookup in this module that is NOT
 * keyed by the session being asked for: its key is (conversation, agent,
 * mentionedUser), which every sender in a thread shares, with the newest run
 * overwriting the rest. So a late callback for a finished run can land on a
 * different user's context — and the backfill would then make that stick.
 *
 * These cover the two gates that stop it: the session id stamped into the row,
 * and for rows written before that stamp existed, contextMatchesRun against the
 * authoritative run row.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const store = new Map<string, string>();

vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      get: async (k: string) => store.get(k) ?? null,
      set: async (k: string, v: string) => (store.set(k, v), "OK"),
      del: async (k: string) => (store.delete(k) ? 1 : 0),
    }),
  },
}));
vi.mock("../db.js", () => ({ prisma: { agent: { findUnique: vi.fn() }, user: { findUnique: vi.fn() } } }));
vi.mock("../queue/run-recovery-worker.js", () => ({ getRecoveryContextForSession: async () => null }));

const {
  setSession,
  getSession,
  resolveSessionContext,
  contextMatchesRun,
  convKey,
} = await import("./session-context.js");
type SessionContext = Awaited<ReturnType<typeof getSession>> & object;

const CONV = "conv-1";
const SLUG = "pokemon-dex";

function ctxFor(overrides: Partial<SessionContext> = {}): SessionContext {
  return {
    mentionedUserId: "bot-1",
    senderId: "user-a",
    senderName: "A",
    channelId: "chan-1",
    channelName: "general",
    conversationId: CONV,
    task: "do the thing",
    agentSlug: SLUG,
    responseMode: "conversation",
    ...overrides,
  } as SessionContext;
}

const run = {
  conversationId: CONV,
  agentSlug: SLUG,
  userId: "user-a",
  orgId: "org-1",
};

const authorities = {
  canonicalUserId: async () => undefined,
  agentOrgId: async () => undefined,
};

beforeEach(() => store.clear());

describe("setSession stamps the owning session", () => {
  it("writes the session id into both the session key and the conv index", async () => {
    await setSession("sess-1", ctxFor());
    const direct = JSON.parse(store.get("session:sess-1") ?? "{}") as SessionContext;
    const indexed = JSON.parse(store.get(convKey(CONV, SLUG, "bot-1")) ?? "{}") as SessionContext;
    expect(direct.sessionId).toBe("sess-1");
    expect(indexed.sessionId).toBe("sess-1");
  });

  it("re-stamps when the same context is saved under a different session", async () => {
    await setSession("sess-1", ctxFor());
    const first = await getSession("sess-1");
    await setSession("sess-2", first!);
    expect((await getSession("sess-2"))?.sessionId).toBe("sess-2");
  });
});

describe("conversation-index fallback — stamped rows", () => {
  it("accepts a hit whose stamped session matches", async () => {
    await setSession("sess-1", ctxFor());
    store.delete("session:sess-1"); // the row expired; only the conv index survives
    const ctx = await resolveSessionContext("sess-1", CONV, SLUG, "bot-1");
    expect(ctx?.senderId).toBe("user-a");
  });

  it("discards a hit stamped with a DIFFERENT session — the cross-user case", async () => {
    // User B's later run overwrote the index key A's run had written.
    await setSession("sess-b", ctxFor({ senderId: "user-b" }));
    const ctx = await resolveSessionContext("sess-a", CONV, SLUG, "bot-1");
    expect(ctx).toBeNull();
  });

  it("does not backfill a discarded context under the asked-for session", async () => {
    await setSession("sess-b", ctxFor({ senderId: "user-b" }));
    await resolveSessionContext("sess-a", CONV, SLUG, "bot-1");
    // The pre-fix code wrote the hit to session:<asked> here, making the wrong
    // context stick for every later callback on that session.
    expect(store.has("session:sess-a")).toBe(false);
  });

  it("backfills an accepted context so later callbacks take the fast path", async () => {
    await setSession("sess-1", ctxFor());
    store.delete("session:sess-1");
    await resolveSessionContext("sess-1", CONV, SLUG, "bot-1");
    expect(store.has("session:sess-1")).toBe(true);
  });

  it("never consults the verifier for a stamped row", async () => {
    await setSession("sess-b", ctxFor({ senderId: "user-b" }));
    const verify = vi.fn(async () => true);
    expect(await resolveSessionContext("sess-a", CONV, SLUG, "bot-1", verify)).toBeNull();
    expect(verify).not.toHaveBeenCalled();
  });
});

describe("conversation-index fallback — legacy rows with no stamp", () => {
  /** Writes a conv-index row the way pre-stamp code did: no sessionId field. */
  async function seedLegacyIndex(ctx: SessionContext): Promise<void> {
    store.set(convKey(CONV, SLUG, ctx.mentionedUserId), JSON.stringify(ctx));
  }

  it("keeps the old behaviour for the callers that pass no verifier", async () => {
    await seedLegacyIndex(ctxFor());
    expect((await resolveSessionContext("sess-1", CONV, SLUG, "bot-1"))?.senderId).toBe("user-a");
  });

  it("defers to the verifier, and discards what it rejects", async () => {
    await seedLegacyIndex(ctxFor());
    expect(await resolveSessionContext("sess-1", CONV, SLUG, "bot-1", async () => false)).toBeNull();
    expect(store.has("session:sess-1")).toBe(false);
  });

  it("treats a rejected verifier as a rejection", async () => {
    await seedLegacyIndex(ctxFor());
    const ctx = await resolveSessionContext("sess-1", CONV, SLUG, "bot-1", async () => {
      throw new Error("lookup failed");
    });
    expect(ctx).toBeNull();
  });

  it("treats a SYNCHRONOUSLY throwing verifier as a rejection too", async () => {
    await seedLegacyIndex(ctxFor());
    // A verifier that isn't declared async throws before a promise exists, so
    // the throw has to be contained here rather than escaping to the caller.
    const sync = (): Promise<boolean> => {
      throw new Error("sync boom");
    };
    await expect(resolveSessionContext("sess-1", CONV, SLUG, "bot-1", sync)).resolves.toBeNull();
    expect(store.has("session:sess-1")).toBe(false);
  });
});

describe("contextMatchesRun — the legacy verification itself", () => {
  it("accepts a context that agrees on conversation, agent, owner and org", async () => {
    const verdict = await contextMatchesRun(ctxFor({ agentOrgId: "org-1" }), run, authorities);
    expect(verdict.ok).toBe(true);
  });

  it("fails closed when there is no run row", async () => {
    const verdict = await contextMatchesRun(ctxFor({ agentOrgId: "org-1" }), null, authorities);
    expect(verdict).toEqual({ ok: false, why: "no run row" });
  });

  it("rejects a run that has no conversation of its own", async () => {
    const verdict = await contextMatchesRun(ctxFor({ agentOrgId: "org-1" }), { ...run, conversationId: null }, authorities);
    expect(verdict).toEqual({ ok: false, why: "run has no conversation" });
  });

  it("rejects a different conversation or agent", async () => {
    expect(await contextMatchesRun(ctxFor({ agentOrgId: "org-1", conversationId: "other" }), run, authorities))
      .toEqual({ ok: false, why: "conversation differs" });
    expect(await contextMatchesRun(ctxFor({ agentOrgId: "org-1", agentSlug: "other" }), run, authorities))
      .toEqual({ ok: false, why: "agent differs" });
  });

  it("rejects another user's context even when conversation and agent match", async () => {
    // Exactly the shared-thread case: only the owner comparison catches it.
    const verdict = await contextMatchesRun(ctxFor({ agentOrgId: "org-1", senderId: "user-b" }), run, authorities);
    expect(verdict).toEqual({ ok: false, why: "owner differs" });
  });

  it("compares the run OWNER, not the sender, for a twin run", async () => {
    // A twin USER_MENTIONED run is persisted under the mentioned user, so a
    // senderId comparison would reject every twin run.
    const twin = ctxFor({ agentOrgId: "org-1", senderId: "user-b", targetUserId: "user-a" });
    expect((await contextMatchesRun(twin, run, authorities)).ok).toBe(true);
  });

  it("uses the mentioned user as owner in approval mode", async () => {
    const approval = ctxFor({ agentOrgId: "org-1", senderId: "user-b", mentionedUserId: "user-a", responseMode: "approval" });
    expect((await contextMatchesRun(approval, run, authorities)).ok).toBe(true);
  });

  it("resolves a raw Spaces alias to the canonical id before rejecting", async () => {
    const legacy = ctxFor({ agentOrgId: "org-1", senderId: "spaces-alias" });
    const verdict = await contextMatchesRun(legacy, run, {
      ...authorities,
      canonicalUserId: async (id) => (id === "spaces-alias" ? "user-a" : undefined),
    });
    expect(verdict.ok).toBe(true);
  });

  it("derives the org from the agent row when the context predates agentOrgId", async () => {
    const verdict = await contextMatchesRun(ctxFor({ agentId: "agent-1" }), run, {
      ...authorities,
      agentOrgId: async (id) => (id === "agent-1" ? "org-1" : undefined),
    });
    expect(verdict.ok).toBe(true);
  });

  it("rejects a derived org that belongs to a different org", async () => {
    const verdict = await contextMatchesRun(ctxFor({ agentId: "agent-1" }), run, {
      ...authorities,
      agentOrgId: async () => "org-2",
    });
    expect(verdict).toEqual({ ok: false, why: "org differs" });
  });

  it("fails closed when the org cannot be determined at all", async () => {
    // No agentOrgId and no agentId: nothing comparable, so it is not accepted.
    const verdict = await contextMatchesRun(ctxFor(), run, authorities);
    expect(verdict).toEqual({ ok: false, why: "org not determinable" });
  });

  it("fails closed when the agent-org lookup throws", async () => {
    const verdict = await contextMatchesRun(ctxFor({ agentId: "agent-1" }), run, {
      ...authorities,
      agentOrgId: async () => {
        throw new Error("db down");
      },
    });
    expect(verdict).toEqual({ ok: false, why: "org not determinable" });
  });
});
