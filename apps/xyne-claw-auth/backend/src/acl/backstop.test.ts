import { describe, expect, it, vi } from "vitest";

vi.mock("./models.js", () => ({
  MODEL_RULES: {
    ChatMessage: { owner: "userId", org: "orgId" },
    Agent: { owner: "ownerUserId", org: "orgId" },
    ScheduledJob: { owner: "userId", org: "orgId", services: { scheduler: "read" } },
    AgentRun: { owner: "userId", org: "orgId", agent: "agentSlug", services: { scheduler: "read" } },
  },
}));

const { enforce, AclBackstopError } = await import("./backstop.js");
const { addGrant, peek, runAs } = await import("./principal.js");
const { memoryDb } = await import("./memory-db.testkit.js");

const alice = { kind: "user" as const, userId: "alice", ids: ["alice", "alice-spaces"], orgId: "org-a" };
const scopeOf = { AND: [{ userId: { in: ["alice", "alice-spaces"] } }, { orgId: "org-a" }] };

describe("the Prisma backstop", () => {
  it("refuses a listed model with no principal, and leaves other models alone", () => {
    expect(() => enforce("ChatMessage", "findMany", {})).toThrow(AclBackstopError);
    expect(enforce("Tool", "findMany", { where: { slug: "x" } })).toEqual({ where: { slug: "x" } });
  });

  it("ANDs the person's scope into reads, updates and deletes, unique ones too", () => {
    runAs(alice, () => {
      expect(enforce("ChatMessage", "findMany", { where: { conversationId: "c" } }).where).toEqual({ AND: [{ conversationId: "c" }, scopeOf] });
      expect(enforce("ChatMessage", "findUnique", { where: { id: "m1" } }).where).toEqual({ id: "m1", AND: [scopeOf] });
      expect(enforce("ChatMessage", "deleteMany", {}).where).toEqual({ AND: [{}, scopeOf] });
      expect(enforce("ChatMessage", "update", { where: { id: "m1", AND: { role: "user" } }, data: { content: "x" } }).where).toEqual({ id: "m1", AND: [{ role: "user" }, scopeOf] });
    });
  });

  it("matches nothing for a person with no org", () => {
    runAs({ ...alice, orgId: undefined }, () => {
      expect(enforce("ChatMessage", "findFirst", {}).where).toEqual({ AND: [{}, { AND: [{ userId: { in: ["alice", "alice-spaces"] } }, { orgId: { in: [] } }] }] });
    });
  });

  it("opens a grant's rows beside the person's own", () => {
    runAs(alice, () => {
      addGrant("ChatMessage", { conversationId: "thread-1", orgId: "org-a" });
      expect(enforce("ChatMessage", "findMany", {}).where).toEqual({ AND: [{}, { OR: [scopeOf, { conversationId: "thread-1", orgId: "org-a" }] }] });
    });
  });

  it("a peek opens its rows to its own lookup only, for reads, still as the person", () => {
    const where = { id: "m1", orgId: "org-a" };
    runAs(alice, () => {
      const seen = peek("ChatMessage", where, () => {
        expect(enforce("ChatMessage", "deleteMany", {}).where).toEqual({ AND: [{}, scopeOf] });
        return enforce("ChatMessage", "findFirst", { where }).where;
      });
      expect(seen).toEqual({ AND: [where, { OR: [scopeOf, where] }] });
      expect(enforce("ChatMessage", "findFirst", { where }).where).toEqual({ AND: [where, scopeOf] });
    });
    expect(() => peek("ChatMessage", where, () => undefined)).toThrow(/principal/);
  });

  it("makes a create name the person and their org, and an update keep them", () => {
    runAs(alice, () => {
      expect(() => enforce("ChatMessage", "create", { data: { userId: "alice-spaces", orgId: "org-a" } })).not.toThrow();
      expect(() => enforce("ChatMessage", "create", { data: { userId: "bob", orgId: "org-a" } })).toThrow(/acting person/);
      expect(() => enforce("ChatMessage", "createMany", { data: [{ userId: "alice", orgId: "org-a" }, { userId: "alice", orgId: "org-b" }] })).toThrow(/acting org/);
      expect(() => enforce("ChatMessage", "updateMany", { where: {}, data: { userId: "bob" } })).toThrow(/another person/);
      expect(() => enforce("ChatMessage", "upsert", { where: { id: "m" }, create: { userId: "bob", orgId: "org-a" }, update: {} })).toThrow(/acting person/);
    });
  });

  it("reads a person or org set through its relation like its column", () => {
    const row = (person: string, org: string) => ({ owner: { connect: { id: person } }, org: { connect: { id: org } } });
    const create = (data: object) => () => enforce("Agent", "create", { data });
    const update = (data: object) => () => enforce("Agent", "update", { where: { id: "r" }, data });
    runAs(alice, () => {
      expect(create(row("alice", "org-a"))).not.toThrow();
      expect(create(row("bob", "org-a"))).toThrow(/acting person/);
      expect(create(row("alice", "org-b"))).toThrow(/acting org/);
      expect(create({ ...row("alice", "org-b"), orgId: "org-a" })).toThrow(/acting org/);
      expect(create({ ownerUserId: "alice", org: { create: { id: "org-a" } } })).toThrow(/acting org/);
      expect(create({ ownerUserId: "alice", org: { connect: { name: "org-a" } } })).toThrow(/acting org/);
      expect(update({ name: "x" })).not.toThrow();
      expect(update({ org: { connect: { id: "org-a" } } })).not.toThrow();
      expect(update({ org: { connect: { id: "org-b" } } })).toThrow(/another org/);
      expect(update({ owner: { disconnect: true } })).toThrow(/another person/);
    });
  });

  it("refuses a grant with an undefined or no field, which Prisma would widen to more rows", () => {
    runAs(alice, () => {
      expect(() => addGrant("ChatMessage", { orgId: undefined, conversationId: "c" })).toThrow(/undefined/);
      expect(() => addGrant("ChatMessage", { orgId: "org-a", conversationId: { in: undefined } })).toThrow(/undefined/);
      expect(() => addGrant("ChatMessage", {})).toThrow(/empty/);
      expect(enforce("ChatMessage", "findMany", {}).where).toEqual({ AND: [{}, scopeOf] });
    });
  });

  it("applies a read-only grant to reads only", () => {
    runAs(alice, () => {
      addGrant("ChatMessage", { conversationId: "thread-1", orgId: "org-a" }, { read: true });
      const opened = { OR: [scopeOf, { conversationId: "thread-1", orgId: "org-a" }] };
      expect(enforce("ChatMessage", "findMany", {}).where).toEqual({ AND: [{}, opened] });
      expect(enforce("ChatMessage", "count", {}).where).toEqual({ AND: [{}, opened] });
      expect(enforce("ChatMessage", "updateMany", { data: {} }).where).toEqual({ AND: [{}, scopeOf] });
      expect(enforce("ChatMessage", "delete", { where: { id: "m1" } }).where).toEqual({ id: "m1", AND: [scopeOf] });
      expect(enforce("ChatMessage", "upsert", { where: { id: "m1" }, create: { userId: "alice", orgId: "org-a" }, update: {} }).where).toEqual({ id: "m1", AND: [scopeOf] });
    });
  });

  it("a view grant shows another person's row but can't change or delete it", async () => {
    const db = memoryDb({ ChatMessage: [{ id: "bob-1", userId: "bob", orgId: "org-a", conversationId: "thread-1", content: "hi" }] });
    const chat = (db.client as Record<string, Record<string, (a: object) => Promise<unknown>>>)["chatMessage"]!;
    await runAs(alice, async () => {
      addGrant("ChatMessage", { conversationId: "thread-1", orgId: "org-a" }, { read: true });
      expect(await chat["findMany"]!({ where: {} })).toHaveLength(1);
      expect(await chat["updateMany"]!({ where: {}, data: { content: "edited" } })).toEqual({ count: 0 });
      expect(await chat["deleteMany"]!({ where: {} })).toEqual({ count: 0 });
    });
    expect(db.tables["ChatMessage"]).toEqual([expect.objectContaining({ id: "bob-1", content: "hi" })]);
  });

  describe("an agent-owned run (owner \"agent\", shared by every agent of the org)", () => {
    const helperRun = { kind: "run" as const, userId: "agent", ids: ["agent"], orgId: "org-a", sessionId: "s-h", agentSlug: "helper" };
    const ownScope = { AND: [{ userId: { in: ["agent"] } }, { orgId: "org-a" }, { agentSlug: "helper" }] };

    it("has only its own agent's rows on a model with an agent field", () => {
      runAs(helperRun, () => {
        expect(enforce("AgentRun", "findMany", { where: { agentSlug: "other" } }).where).toEqual({ AND: [{ agentSlug: "other" }, ownScope] });
        expect(enforce("AgentRun", "findUnique", { where: { sessionId: "s-o" } }).where).toEqual({ sessionId: "s-o", AND: [ownScope] });
        // A model without one is unchanged.
        expect(enforce("ChatMessage", "findMany", {}).where).toEqual({ AND: [{}, { AND: [{ userId: { in: ["agent"] } }, { orgId: "org-a" }] }] });
      });
    });

    it("creates and updates only its own agent's rows", () => {
      runAs(helperRun, () => {
        expect(() => enforce("AgentRun", "create", { data: { userId: "agent", orgId: "org-a", agentSlug: "helper" } })).not.toThrow();
        expect(() => enforce("AgentRun", "create", { data: { userId: "agent", orgId: "org-a", agentSlug: "other" } })).toThrow(/acting agent/);
        expect(() => enforce("AgentRun", "create", { data: { userId: "agent", orgId: "org-a" } })).toThrow(/acting agent/);
        expect(() => enforce("AgentRun", "updateMany", { where: {}, data: { agentSlug: "other" } })).toThrow(/another agent/);
        expect(() => enforce("AgentRun", "upsert", { where: { sessionId: "s" }, create: { userId: "agent", orgId: "org-a", agentSlug: "other" }, update: {} })).toThrow(/acting agent/);
      });
    });

    it("names no agent, or isn't a run: no rows", () => {
      const none = { AND: [{ userId: { in: ["agent"] } }, { orgId: "org-a" }, { agentSlug: { in: [] } }] };
      runAs({ ...helperRun, agentSlug: undefined }, () => {
        expect(enforce("AgentRun", "findMany", {}).where).toEqual({ AND: [{}, none] });
        expect(() => enforce("AgentRun", "create", { data: { userId: "agent", orgId: "org-a", agentSlug: "helper" } })).toThrow(/acting agent/);
      });
      runAs({ kind: "user", userId: "agent", ids: ["agent"], orgId: "org-a" }, () => {
        expect(enforce("AgentRun", "findMany", {}).where).toEqual({ AND: [{}, none] });
      });
    });

    it("leaves a person's run and a person unchanged", () => {
      runAs({ kind: "run", userId: "alice", ids: ["alice"], orgId: "org-a", sessionId: "s-a", agentSlug: "helper" }, () => {
        expect(enforce("AgentRun", "findMany", {}).where).toEqual({ AND: [{}, { AND: [{ userId: { in: ["alice"] } }, { orgId: "org-a" }] }] });
        expect(() => enforce("AgentRun", "create", { data: { userId: "alice", orgId: "org-a", agentSlug: "other" } })).not.toThrow();
      });
    });
  });

  it("gives a service only what its rule lists", () => {
    runAs({ kind: "service", name: "scheduler" }, () => {
      expect(enforce("ScheduledJob", "findMany", { where: { enabled: true } })).toEqual({ where: { enabled: true } });
      expect(() => enforce("ScheduledJob", "update", { where: { id: "j" }, data: {} })).toThrow(/scheduler service/);
      expect(() => enforce("ChatMessage", "findMany", {})).toThrow(/scheduler service/);
    });
  });
});
