import type { Request } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "../principal.js";

const m = vi.hoisted(() => ({
  agents: [] as Array<{ id: string; orgId: string; slug: string; spacesAppId?: string; config: unknown; delegationTier: string | null }>,
  subagents: [] as Array<{ id: string; orgId: string; name: string; enabled: boolean }>,
  runs: new Map<string, { canvasConversationId: string | null; conversationId?: string; agentSlug?: string }>(),
  questions: new Map<string, { userId: string }>(),
}));

vi.mock("../../db.js", () => ({
  prisma: {
    agent: {
      findUnique: vi.fn(async ({ where }: { where: { spacesAppId?: string; orgId_slug?: { orgId: string; slug: string } } }) =>
        m.agents.find((a) => (where.spacesAppId ? a.spacesAppId === where.spacesAppId : a.orgId === where.orgId_slug?.orgId && a.slug === where.orgId_slug?.slug)) ?? null),
      findFirst: vi.fn(async ({ where }: { where: { id: string; orgId: string } }) => m.agents.find((a) => a.id === where.id && a.orgId === where.orgId) ?? null),
    },
    subagentDefinition: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; orgId: string; enabled: boolean; name?: { in: string[] } } }) =>
        m.subagents.find((s) => s.id === where.id && s.orgId === where.orgId && s.enabled && (!where.name || where.name.in.includes(s.name))) ?? null),
    },
    agentRun: { findUnique: vi.fn(async ({ where }: { where: { sessionId: string } }) => m.runs.get(where.sessionId) ?? null) },
  },
}));
vi.mock("../../lib/pending-questions.js", () => ({ getQuestion: vi.fn(async (id: string) => m.questions.get(id) ?? null) }));

const CALL = vi.hoisted(() => "a2a_0b0c2f5e-7d1a-4c3b-9e8f-1a2b3c4d5e6f");
vi.mock("./conversation.js", () => ({ write: vi.fn(async (p: { userId: string }, id: string) => id.startsWith("a2a_") && p.userId !== "user-b") }));

const { canvasRun, ownQuestion, ownSession, ownSubagent, self } = await import("./runtime.js");

const userA: Principal = { kind: "user", userId: "user-a", ids: ["user-a", "spaces-a"], orgId: "org-1" };
const userB: Principal = { kind: "user", userId: "user-b", ids: ["user-b"], orgId: "org-1" };
const userC: Principal = { kind: "user", userId: "user-c", ids: ["user-c"], orgId: "org-2" };
const run = (over: Partial<Extract<Principal, { kind: "run" }>> = {}): Principal =>
  ({ kind: "run", userId: "user-a", ids: ["user-a"], orgId: "org-1", sessionId: "s-1", agentSlug: "helper", ...over });
const req = (spacesAppId?: string) => ({ session: spacesAppId ? { spacesAppId } : {} }) as unknown as Request;
const service: Principal = { kind: "service", name: "xyne-claw" };

beforeEach(() => {
  m.agents = [
    { id: "ag-1", orgId: "org-1", slug: "helper", spacesAppId: "app-1", config: { tools: { subagents: ["researcher"] } }, delegationTier: null },
    { id: "ag-2", orgId: "org-1", slug: "other", config: { tools: { subagents: ["writer"] } }, delegationTier: null },
    { id: "ag-3", orgId: "org-1", slug: "boss", config: {}, delegationTier: "orchestrator" },
    { id: "ag-4", orgId: "org-2", slug: "helper", config: { tools: { subagents: ["researcher"] } }, delegationTier: null },
  ];
  m.subagents = [
    { id: "sub-research", orgId: "org-1", name: "researcher", enabled: true },
    { id: "sub-writer", orgId: "org-1", name: "writer", enabled: true },
    { id: "sub-off", orgId: "org-1", name: "researcher-old", enabled: false },
    { id: "sub-research-2", orgId: "org-2", name: "researcher", enabled: true },
  ];
  m.runs = new Map([["s-1", { canvasConversationId: "desk-canvas-cv-1" }], ["s-2", { canvasConversationId: null }], ["s-retry", { canvasConversationId: "desk-canvas-cv-1" }]]);
  m.questions = new Map([["q-a", { userId: "spaces-a" }]]);
});

describe("self", () => {
  it("is any of the person's ids, never another's", () => {
    expect(self(userA, "user-a")).toBe(true);
    expect(self(userA, "spaces-a")).toBe(true);
    expect(self(userA, "user-b")).toBe(false);
    expect(self(service, "user-a")).toBe(false);
  });
});

describe("ownSubagent", () => {
  it("admits a subagent the run's own agent selected", async () => {
    expect(await ownSubagent(run(), "sub-research", req())).toBe(true);
    expect(await ownSubagent(run({ agentSlug: undefined }), "sub-research", req("app-1"))).toBe(true);
  });

  it("refuses another agent's subagent, another org's, a disabled one, and any for a person or service", async () => {
    expect(await ownSubagent(run(), "sub-writer", req())).toBe(false);
    expect(await ownSubagent(run(), "sub-research-2", req())).toBe(false);
    expect(await ownSubagent(run({ orgId: "org-2" }), "sub-research", req())).toBe(false);
    expect(await ownSubagent(run(), "sub-off", req())).toBe(false);
    expect(await ownSubagent(run({ agentSlug: "other" }), "sub-research", req("app-1"))).toBe(false);
    for (const p of [userA, service]) expect(await ownSubagent(p, "sub-research", req())).toBe(false);
  });

  it("lets an orchestrator name its own org's subagents only", async () => {
    expect(await ownSubagent(run({ agentSlug: "boss" }), "sub-writer", req())).toBe(true);
    expect(await ownSubagent(run({ agentSlug: "boss" }), "sub-research-2", req())).toBe(false);
  });
});

describe("ownQuestion", () => {
  it("is the question's own person's, by any of their ids", async () => {
    expect(await ownQuestion(run({ ids: ["user-a", "spaces-a"] }), "q-a")).toBe(true);
    expect(await ownQuestion(run({ userId: "user-b", ids: ["user-b"] }), "q-a")).toBe(false);
    expect(await ownQuestion(run({ userId: "user-c", ids: ["user-c"], orgId: "org-2" }), "q-a")).toBe(false);
    expect(await ownQuestion(run(), "q-missing")).toBe(false);
    expect(await ownQuestion(service, "q-a")).toBe(false);
  });
});

describe("canvasRun", () => {
  it("is the run generating that canvas only", async () => {
    expect(await canvasRun(run(), "cv-1")).toBe(true);
    expect(await canvasRun(run(), "cv-2")).toBe(false);
    expect(await canvasRun(run({ sessionId: "s-2" }), "cv-1")).toBe(false);
    // A retry's row carries its root's binding; a session with no row is bound to nothing.
    expect(await canvasRun(run({ sessionId: "s-retry" }), "cv-1")).toBe(true);
    expect(await canvasRun(run({ sessionId: "s-missing" }), "cv-1")).toBe(false);
    expect(await canvasRun(userA, "cv-1")).toBe(false);
  });
});

describe("ownSession", () => {
  const from = (sessionConversationId?: string) => ({ session: { sessionConversationId } }) as unknown as Request;

  it("is the session its token names, under its own agent", async () => {
    expect(await ownSession(run(), "conv-1_helper", from("conv-1"))).toBe(true);
    expect(await ownSession(run(), "conv-1__branch__m-1_helper", from("conv-1__branch__m-1"))).toBe(true);
    for (const key of ["conv-2_helper", "conv-1_other", "conv-1", "conv-1__branch__m-1_helper", `${CALL}_helper`]) {
      expect(await ownSession(run(), key, from("conv-1"))).toBe(false);
    }
  });

  it("keeps a twin's session to its person", async () => {
    const twin = run({ agentSlug: "digital-twin" });
    expect(await ownSession(twin, "conv-1-usera_digital-twin", from("conv-1"))).toBe(true);
    expect(await ownSession(twin, "conv-1-userb_digital-twin", from("conv-1"))).toBe(false);
  });

  it("lets a callee use an a2a conversation its person may write in", async () => {
    expect(await ownSession(run(), `${CALL}_helper`, from())).toBe(true);
    expect(await ownSession(run({ agentSlug: "digital-twin" }), `${CALL}-usera_digital-twin`, from())).toBe(true);
    expect(await ownSession(run({ userId: "user-b", ids: ["user-b"] }), `${CALL}_helper`, from())).toBe(false);
    expect(await ownSession(run(), `${CALL}_other`, from())).toBe(false);
  });

  it("never takes another agent's key for its own, however the two are named", async () => {
    expect(await ownSession(run({ agentSlug: "bar" }), `${CALL}_foo_bar`, from())).toBe(false);
    expect(await ownSession(run({ agentSlug: "foo_bar" }), `${CALL}_foo_bar`, from())).toBe(true);
    expect(await ownSession(run({ agentSlug: "bar" }), "a2a_not-a-uuid_bar", from())).toBe(false);
    for (const key of [CALL, `${CALL}_helper`]) expect(await ownSession(run({ agentSlug: undefined }), key, from())).toBe(false);
  });

  it("takes an older token's session from its run's row, never for a callee of that run", async () => {
    m.runs.set("s-1", { canvasConversationId: null, conversationId: "conv-1", agentSlug: "helper" });
    expect(await ownSession(run(), "conv-1_helper", from())).toBe(true);
    expect(await ownSession(run(), "conv-2_helper", from())).toBe(false);
    expect(await ownSession(run({ agentSlug: "other" }), "conv-1_other", from())).toBe(false);
  });

  it("is nobody's but a run's", async () => {
    expect(await ownSession(service, "conv-1_helper", from("conv-1"))).toBe(false);
    expect(await ownSession(userA, "conv-1_helper", from("conv-1"))).toBe(false);
  });
});
