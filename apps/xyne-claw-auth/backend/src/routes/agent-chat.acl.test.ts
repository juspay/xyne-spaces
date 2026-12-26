import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { guard, type GuardSpec } from "../acl/guard.js";
import { runAs, type Principal } from "../acl/principal.js";

/**
 * Who may post into, or fork, a conversation (agent-chat.ts POST /:slug/chat and
 * POST /:slug/chat/:convId/fork). The routes' guard specs are checked against its source below
 * and exercised here with the real policies and the real Prisma backstop (acl/backstop.ts
 * `enforce`) over an in-memory store; agent-chat.routes.acl.test.ts drives the router itself.
 */

type Row = Record<string, any>;
const db = vi.hoisted(() => ({ tables: {} as Record<string, Row[]> }));

/** Just enough of Prisma's where-matching for the queries the policies issue. */
function matches(row: Row, where: Row | undefined): boolean {
  for (const [key, cond] of Object.entries(where ?? {})) {
    if (key === "AND") { if (!(cond as Row[]).every((w) => matches(row, w))) return false; continue; }
    if (key === "OR") { if (!(cond as Row[]).some((w) => matches(row, w))) return false; continue; }
    const value = row[key];
    if (cond && typeof cond === "object" && !Array.isArray(cond)) {
      if ("in" in cond) { if (!(cond["in"] as unknown[]).includes(value)) return false; continue; }
      if ("some" in cond) { if (!((value as Row[] | undefined) ?? []).some((r) => matches(r, cond["some"]))) return false; continue; }
      // A compound unique key (orgId_slug: { orgId, slug }).
      if (!matches(row, cond as Row)) return false;
      continue;
    }
    if (value !== cond) return false;
  }
  return true;
}

vi.mock("../db.js", async () => {
  const { enforce } = await import("../acl/backstop.js");
  const model = (name: string) => {
    const table = () => (db.tables[name] ??= []);
    const run = <T>(op: string, args: Row, fn: (a: Row) => T): T => fn(enforce(name, op, args as never) as Row);
    return {
      findUnique: async (args: Row) => run("findUnique", args, (a) => table().find((r) => matches(r, a["where"])) ?? null),
      findFirst: async (args: Row) => run("findFirst", args, (a) => table().find((r) => matches(r, a["where"])) ?? null),
      findMany: async (args: Row) => run("findMany", args, (a) => table().filter((r) => matches(r, a["where"]))),
      create: async (args: Row) => run("create", args, (a) => { const row = { id: `${name}-${table().length + 1}`, ...a["data"] }; table().push(row); return row; }),
      createMany: async (args: Row) => run("createMany", args, (a) => {
        let count = 0;
        for (const data of a["data"] as Row[]) {
          if (table().some((r) => r["id"] === data["id"])) continue;
          table().push({ ...data });
          count += 1;
        }
        return { count };
      }),
    };
  };
  return { prisma: new Proxy({}, { get: (_t, prop: string) => model(prop.charAt(0).toUpperCase() + prop.slice(1)) }) };
});

vi.mock("../middleware/agent-acl.js", () => ({ isAgentAdmin: vi.fn(async () => false) }));
vi.mock("../lib/conversation-access.js", () => ({
  baseConversationId: (id: string) => id.split("__branch__")[0] || undefined,
  checkConversationAccess: vi.fn(async () => "unknown"),
}));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

const agent = await import("../acl/policies/agent.js");
const conversation = await import("../acl/policies/conversation.js");
const attachment = await import("../acl/policies/attachment.js");

// The guard specs of the two routes, as written in agent-chat.ts (checked against its source below).
const CHAT: GuardSpec = {
  who: ["user"],
  params: { slug: agent.invoke },
  body: { conversationId: conversation.write, designArtifactAttachmentId: attachment.own },
};
const FORK: GuardSpec = {
  who: ["user"],
  params: { slug: agent.see, convId: conversation.write },
  body: { targetConversationId: conversation.write },
  required: ["targetConversationId"],
};

const A: Principal = { kind: "user", userId: "user-a", ids: ["user-a", "spaces-a"], orgId: "org-1" };
const B: Principal = { kind: "user", userId: "user-b", ids: ["user-b"], orgId: "org-1" };
const C: Principal = { kind: "user", userId: "user-c", ids: ["user-c"], orgId: "org-2" };

/** Run the guard as `p`; when it lets the request through, the "handler" writes a message as `p`. */
async function post(spec: GuardSpec, p: Principal, req: { params?: Row; body?: Row }): Promise<number> {
  const { prisma } = await import("../db.js");
  let status = 200;
  const res = { status: (code: number) => { status = code; return res; }, json: () => res } as unknown as Response;
  await runAs(p, async () => {
    let passed = false;
    await guard(spec)({ params: {}, query: {}, body: {}, ...req, method: "POST", url: "/" } as unknown as Request, res, () => { passed = true; });
    if (!passed) return;
    const conversationId = (req.body?.["targetConversationId"] ?? req.body?.["conversationId"]) as string;
    if (p.kind === "service") return;
    await prisma.chatMessage.create({ data: { conversationId, agentSlug: "helper", userId: p.userId, orgId: p.orgId!, role: "user", content: "hi" } });
  });
  return status;
}

const rows = (table: string) => db.tables[table] ?? [];

beforeEach(() => {
  db.tables = {
    Agent: [
      { id: "ag-1", orgId: "org-1", slug: "helper", scope: "global", ownerUserId: null, config: null, shares: [] },
      { id: "ag-2", orgId: "org-1", slug: "private-a", scope: "personal", ownerUserId: "user-a", config: null, shares: [] },
      { id: "ag-3", orgId: "org-2", slug: "helper", scope: "global", ownerUserId: null, config: null, shares: [] },
    ],
    Conversation: [{ id: "chat-a", orgId: "org-1", ownerUserId: "user-a", kind: "direct" }],
    ChatMessage: [{ id: "m-1", conversationId: "chat-a", agentSlug: "helper", userId: "user-a", orgId: "org-1", role: "user", content: "mine" }],
    ChatAttachment: [{ id: "att-a", uploaderUserId: "user-a", orgId: "org-1" }],
  };
});

describe("agent-chat.ts declares these guards", () => {
  const source = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "agent-chat.ts"), "utf8");
  const squash = (s: string) => s.replace(/\s+/g, " ");
  it("POST /:slug/chat", () => {
    expect(squash(source)).toContain(squash(`"/:slug/chat", runStartLimiter, guard({ who: ["user"], params: { slug: agentAcl.invoke }, body: { conversationId: conversation.write, designArtifactAttachmentId: attachment.own }, }),`));
  });
  it("POST /:slug/chat/:convId/fork", () => {
    expect(squash(source)).toContain(squash(`"/:slug/chat/:convId/fork", guard({ who: ["user"], params: { slug: agentAcl.seen, convId: conversation.write }, body: { targetConversationId: conversation.write }, required: ["targetConversationId"], }),`));
  });
});

describe("POST /:slug/chat into a conversation", () => {
  it("lets the owner write, under any of their ids", async () => {
    expect(await post(CHAT, A, { params: { slug: "helper" }, body: { conversationId: "chat-a" } })).toBe(200);
    expect(rows("ChatMessage").filter((m) => m["conversationId"] === "chat-a")).toHaveLength(2);
  });

  it("404s another person in the same org and one in another org, writing nothing", async () => {
    for (const p of [B, C]) {
      expect(await post(CHAT, p, { params: { slug: "helper" }, body: { conversationId: "chat-a" } })).toBe(404);
    }
    expect(rows("ChatMessage")).toHaveLength(1);
    expect(rows("Conversation")).toEqual([expect.objectContaining({ id: "chat-a", ownerUserId: "user-a" })]);
  });

  it("refuses a branch id of someone else's conversation", async () => {
    expect(await post(CHAT, B, { params: { slug: "helper" }, body: { conversationId: "chat-a__branch__m-1" } })).toBe(404);
  });

  it("claims a new id for its first writer; later the owner alone writes", async () => {
    expect(await post(CHAT, B, { params: { slug: "helper" }, body: { conversationId: "chat-6f1c2a9e-7b1d-4c8a-9e2f-0a1b2c3d4e01" } })).toBe(200);
    expect(rows("Conversation").find((c) => c["id"] === "chat-6f1c2a9e-7b1d-4c8a-9e2f-0a1b2c3d4e01")).toMatchObject({ ownerUserId: "user-b", orgId: "org-1" });
    expect(await post(CHAT, A, { params: { slug: "helper" }, body: { conversationId: "chat-6f1c2a9e-7b1d-4c8a-9e2f-0a1b2c3d4e01" } })).toBe(404);
  });

  it("refuses an agent the caller can't see, and a design artifact they didn't upload", async () => {
    expect(await post(CHAT, B, { params: { slug: "private-a" }, body: { conversationId: "chat-6f1c2a9e-7b1d-4c8a-9e2f-0a1b2c3d4e03" } })).toBe(404);
    expect(await post(CHAT, B, { params: { slug: "helper" }, body: { designArtifactAttachmentId: "att-a" } })).toBe(404);
    expect(rows("ChatMessage")).toHaveLength(1);
  });

  it("refuses a caller that isn't a person", async () => {
    expect(await post(CHAT, { kind: "service", name: "xyne-claw" }, { params: { slug: "helper" }, body: { conversationId: "chat-a" } })).toBe(403);
  });
});

describe("POST /:slug/chat/:convId/fork", () => {
  it("lets the owner fork into a new conversation, which becomes theirs", async () => {
    expect(await post(FORK, A, { params: { slug: "helper", convId: "chat-a" }, body: { targetConversationId: "chat-6f1c2a9e-7b1d-4c8a-9e2f-0a1b2c3d4e02" } })).toBe(200);
    expect(rows("Conversation").find((c) => c["id"] === "chat-6f1c2a9e-7b1d-4c8a-9e2f-0a1b2c3d4e02")).toMatchObject({ ownerUserId: "user-a" });
  });

  it("404s forking into someone else's conversation, from B in the org and C outside it", async () => {
    // B and C fork their own new chat into A's conversation.
    for (const [p, own] of [[B, "chat-6f1c2a9e-7b1d-4c8a-9e2f-0a1b2c3d4e08"], [C, "chat-6f1c2a9e-7b1d-4c8a-9e2f-0a1b2c3d4e09"]] as const) {
      expect(await post(FORK, p, { params: { slug: "helper", convId: own }, body: { targetConversationId: "chat-a" } })).toBe(404);
    }
    expect(rows("ChatMessage").filter((m) => m["conversationId"] === "chat-a")).toHaveLength(1);
  });

  it("404s forking out of someone else's conversation", async () => {
    expect(await post(FORK, B, { params: { slug: "helper", convId: "chat-a" }, body: { targetConversationId: "chat-6f1c2a9e-7b1d-4c8a-9e2f-0a1b2c3d4e04" } })).toBe(404);
    expect(rows("ChatMessage").filter((m) => m["conversationId"] === "chat-6f1c2a9e-7b1d-4c8a-9e2f-0a1b2c3d4e04")).toHaveLength(0);
  });

  it("stops the fork when the agent isn't visible to the caller", async () => {
    expect(await post(FORK, B, { params: { slug: "private-a", convId: "chat-6f1c2a9e-7b1d-4c8a-9e2f-0a1b2c3d4e05" }, body: { targetConversationId: "chat-6f1c2a9e-7b1d-4c8a-9e2f-0a1b2c3d4e06" } })).toBe(404);
    expect(rows("ChatMessage").filter((m) => m["conversationId"] === "chat-6f1c2a9e-7b1d-4c8a-9e2f-0a1b2c3d4e06")).toHaveLength(0);
  });

  it("requires a target", async () => {
    expect(await post(FORK, A, { params: { slug: "helper", convId: "chat-a" }, body: {} })).toBe(400);
  });
});
