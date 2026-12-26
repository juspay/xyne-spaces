import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { bankIdForAgentOrg } from "xyne-claw-shared";

/**
 * Memory routes against an in-memory prisma running the real ACL backstop
 * (acl/memory-db.testkit.ts) and the real memory-bank policy. Org 1 has agent
 * "helper", private to its owner A; B is another member of org 1; C owns an
 * agent with the same slug in org 2. Banks are per org, so C's calls land in
 * org 2's bank and never touch org 1's.
 */

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, any>>>,
  memories: [] as Array<{ id: string; content: string; tags: string[] }>,
  agentAdmins: new Set<string>(),
  jobs: new Map<string, { data: Record<string, string> }>(),
}));

const provider = vi.hoisted(() => ({
  name: "fake",
  capabilities: { entityGraph: true },
  listMemories: vi.fn(async () => ({ memories: state.memories, total: state.memories.length })),
  getMemory: vi.fn(async (_bank: string, id: string) => state.memories.find((m) => m.id === id) ?? null),
  getMemoryHistory: vi.fn(async () => []),
  getEntityGraph: vi.fn(async () => ({ nodes: [], edges: [] })),
  recall: vi.fn(async () => state.memories.map((m) => ({ ...m, text: m.content }))),
  deleteMemory: vi.fn(async () => undefined),
  clearAll: vi.fn(async () => 3),
  deleteByTag: vi.fn(async () => 2),
  consolidate: vi.fn(async () => ({ operationId: "op", deduplicated: false })),
  ensureBank: vi.fn(async () => undefined),
  retain: vi.fn(async () => [{ id: "new-mem" }]),
}));

vi.mock("xyne-claw-shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("xyne-claw-shared")>()),
  getMemoryProvider: () => provider,
}));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  createTraceId: () => "t",
}));
// The curators are paused (G4 step 1): the pause guard passes here so the routes' access rules stay covered.
vi.mock("../lib/http.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/http.js")>()),
  pausedFor: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock("../middleware/require-auth.js", () => ({
  requireUserAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireAgentRun: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock("../middleware/agent-acl.js", () => ({
  isAgentAdmin: vi.fn(async (userId: string, orgId: string) => state.agentAdmins.has(`${orgId}|${userId}`)),
  isOrgAdmin: vi.fn(async () => false),
  getRequesterId: () => undefined,
}));
const { isTextOf } = vi.hoisted(() => ({ isTextOf: vi.fn(async (_actor: unknown, _id: string, _target: unknown) => true) }));
vi.mock("../lib/data-plane.js", async (importOriginal) => ({ ...(await importOriginal<object>()), isTextOf }));
vi.mock("../lib/users-jit.js", () => ({ resolveClawUserIdForSpacesIdentity: vi.fn(async () => undefined) }));
// Agent visibility is acl/policies/agent.ts's (its relation filters are beyond the testkit):
// global agents are seen by the org, shares say who edits.
vi.mock("../acl/policies/agent.js", () => {
  const find = (p: { orgId?: string }, slug: string) => (state.tables["Agent"] ?? []).find((a) => a["orgId"] === p.orgId && a["slug"] === slug);
  return {
    see: async (p: { ids: string[]; orgId?: string }, slug: string) => {
      const a = find(p, slug);
      return !!a && (a["scope"] === "global" || p.ids.includes(a["ownerUserId"]) || (a["editors"] ?? []).some((e: string) => p.ids.includes(e)));
    },
    edit: async (p: { ids: string[]; orgId?: string }, slug: string) => {
      const a = find(p, slug);
      return !!a && (p.ids.includes(a["ownerUserId"]) || (a["editors"] ?? []).some((e: string) => p.ids.includes(e)));
    },
    ownRun: (p: { kind: string; agentSlug?: string }, slug: string) => p.kind === "run" && p.agentSlug === slug,
  };
});
vi.mock("../repositories/index.js", () => ({
  agentRepository: {
    findBySlug: vi.fn(async (slug: string, orgId: string) => (state.tables["Agent"] ?? []).find((a) => a["slug"] === slug && a["orgId"] === orgId) ?? null),
    update: vi.fn(async () => undefined),
  },
}));
vi.mock("../queue/agent-backfill-queue.js", () => ({
  getAgentBackfillQueue: () => ({
    getJob: async (id: string) => {
      const job = state.jobs.get(id);
      return job ? { ...job, getState: async () => "completed", returnvalue: { batchesCreated: 1 } } : null;
    },
  }),
  enqueueAgentBackfill: vi.fn(async (data: Record<string, string>) => {
    const id = `agent-backfill_${data["orgId"]}_${data["agentSlug"]}_${data["from"]}_${data["to"]}`;
    state.jobs.set(id, { data });
    return id;
  }),
}));
vi.mock("../services/memoryCronService.js", () => ({
  curateApprovedTranscript: vi.fn(async () => []),
  persistSubsystemReviews: vi.fn(async () => []),
  readSessionTranscript: vi.fn(async () => null),
}));
vi.mock("../services/sessionCurator.js", () => ({
  classifySessionSubsystemForBank: vi.fn(async () => null),
  distillSessionFile: vi.fn(async () => []),
  parseSessionFile: vi.fn(async () => ({ transcript: "t", meta: {} })),
}));
vi.mock("../services/memoryRetentionService.js", () => ({ runRetentionSweep: vi.fn(async () => ({ scanned: 0 })) }));
vi.mock("../services/twinMemoryBank.js", () => ({
  ensureTwinBank: vi.fn(async () => undefined),
  twinObservationScopes: (id: string) => [[`user:${id}`]],
  VERBATIM_IMPORT_STRATEGY: "v",
}));
vi.mock("../db.js", async () => {
  const { memoryDb } = await import("../acl/memory-db.testkit.js");
  const db = memoryDb(new Proxy({}, {
    get: (_t, model: string) => state.tables[model],
    set: (_t, model: string, rows) => { state.tables[model] = rows; return true; },
  }) as never);
  return { prisma: db.client };
});

const { runAs } = await import("../acl/principal.js");
type Principal = import("../acl/principal.js").Principal;
const { runRetentionSweep } = await import("../services/memoryRetentionService.js");

const ORG1 = "org1aaaa";
const ORG2 = "org2bbbb";
const BANK1 = bankIdForAgentOrg("helper", ORG1);
const BANK2 = bankIdForAgentOrg("helper", ORG2);

const user = (userId: string, orgId = ORG1): Principal => ({ kind: "user", userId, ids: [userId], orgId });
const A = user("user-a");
const B = user("user-b");
const D = user("user-d"); // EDITOR share on helper
const C = user("user-c", ORG2);
const runOf = (userId: string, agentSlug: string, orgId = ORG1): Principal =>
  ({ kind: "run", userId, ids: [userId], orgId, sessionId: "sess-run", agentSlug });

async function call(
  p: Principal,
  method: string,
  url: string,
  body: Record<string, unknown> = {},
  router: "user" | "internal" = "user",
): Promise<{ status: number; body: Record<string, any> }> {
  const { memoryRouter, memoryInternalRouter } = await import("./memory.js");
  const target = router === "user" ? memoryRouter : memoryInternalRouter;
  const send = () => new Promise<{ status: number; body: Record<string, any> }>((resolve, reject) => {
    let statusCode = 200;
    const req = {
      method,
      url,
      originalUrl: url,
      headers: {},
      body,
      query: Object.fromEntries(new URL(url, "http://test").searchParams),
    } as unknown as Request;
    const res = {
      headersSent: false,
      status(code: number) { statusCode = code; return this; },
      setHeader() { return this; },
      json(payload: Record<string, any>) { resolve({ status: statusCode, body: payload }); return this; },
    } as unknown as Response;
    (target as unknown as { handle: (req: Request, res: Response, next: (err?: unknown) => void) => void })
      .handle(req, res, (err?: unknown) => (err ? reject(err) : resolve({ status: 404, body: {} })));
  });
  return runAs(p, send);
}

const review = (over: Record<string, unknown>) => ({
  id: "rev-1", agentSlug: "helper", orgId: ORG1, userId: null, hindsightMemoryId: "m-shared", content: "fact",
  scope: "shared", subsystem: "deploys", sessionId: null, action: "create", curatorConfidence: null, status: "pending",
  ...over,
});

beforeEach(() => {
  state.tables = {
    Agent: [
      { id: "ag-1", orgId: ORG1, slug: "helper", scope: "private", ownerUserId: "user-a", editors: ["user-d"], name: "Helper", description: null, config: {} },
      { id: "ag-2", orgId: ORG2, slug: "helper", scope: "private", ownerUserId: "user-c", editors: [], name: "Helper", description: null, config: {} },
    ],
    User: [
      { id: "user-a", orgId: ORG1 }, { id: "user-b", orgId: ORG1 }, { id: "user-c", orgId: ORG2 }, { id: "user-d", orgId: ORG1 },
    ],
    PendingMemoryReview: [review({}), review({ id: "rev-2", orgId: ORG2 })],
    PendingBatchReview: [{ id: "batch-1", agentSlug: "helper", orgId: ORG1, reviewDate: "2026-12-18", status: "pending", sessionIds: ["s-a"], approvedSessionIds: [] }],
    MemoryRecallHit: [],
    AgentMemoryFile: [
      { id: "f-twin", orgId: ORG1, agentSlug: "digital-twin", userId: "user-a", name: "soul.md", content: "A's soul", loadInPrompt: true, sortOrder: 0, updatedAt: new Date(0) },
      { id: "f-helper", orgId: ORG1, agentSlug: "helper", userId: "user-a", name: "notes.md", content: "helper notes", loadInPrompt: true, sortOrder: 0, updatedAt: new Date(0) },
    ],
    UserMemoryCandidate: [],
  };
  state.memories = [
    { id: "m-shared", content: "deploys go through Argo", tags: ["shared", "subsystem:deploys"] },
    { id: "m-mine", content: "A's own note", tags: ["user:user-a"] },
    { id: "m-theirs", content: "B's private note", tags: ["user:user-b"] },
  ];
  state.agentAdmins = new Set();
  state.jobs = new Map();
  vi.clearAllMocks();
});

describe("memory bank routes: who may read", () => {
  const reads: Array<[string, string, Record<string, unknown>?]> = [
    ["GET", "/banks/helper/memories"],
    ["GET", "/banks/helper/stats"],
    ["GET", "/banks/helper/subsystem-graph"],
    ["GET", "/banks/helper/graph"],
    ["POST", "/banks/helper/recall", { query: "deploys" }],
    ["GET", "/banks/helper/memories/m-shared/history"],
    ["GET", "/banks/helper/status"],
  ];

  it("404s every read from a member who can't see the agent, and touches no bank", async () => {
    for (const [method, url, body] of reads) {
      expect((await call(B, method, url, body)).status, `${method} ${url}`).toBe(404);
    }
    expect(provider.listMemories).not.toHaveBeenCalled();
    expect(provider.recall).not.toHaveBeenCalled();
  });

  it("reads the caller's own org's bank: the owner reads org 1's, another org's same slug reads org 2's", async () => {
    expect((await call(A, "GET", "/banks/helper/memories")).status).toBe(200);
    expect(provider.listMemories).toHaveBeenLastCalledWith(BANK1, expect.anything());
    expect((await call(C, "GET", "/banks/helper/memories")).status).toBe(200);
    expect(provider.listMemories).toHaveBeenLastCalledWith(BANK2, expect.anything());
    expect(BANK1).not.toBe(BANK2);
  });

  it("never lists or recalls another person's user-scoped memories from a shared bank", async () => {
    const listed = await call(A, "GET", "/banks/helper/memories");
    expect(listed.body["data"].map((m: { id: string }) => m.id)).toEqual(["m-shared", "m-mine"]);
    const recalled = await call(A, "POST", "/banks/helper/recall", { query: "anything" });
    expect(recalled.body["data"].memories.map((m: { id: string }) => m.id)).toEqual(["m-shared", "m-mine"]);
  });
});

describe("the Digital Twin's shared bank: only memories tagged with the caller come back", () => {
  type Body = Record<string, any>;
  const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);
  beforeEach(() => {
    // Each names its own entity and subsystem, so a graph shows which memories it was made from.
    state.memories = [
      { id: "mine", content: "about Alpha", tags: ["user:user-a", "subsystem:one"] },
      { id: "theirs", content: "about Bravo", tags: ["user:user-b", "subsystem:two"] },
      { id: "untagged", content: "about Charlie", tags: ["subsystem:three"] },
    ];
    provider.getEntityGraph.mockResolvedValue({ nodes: ["Alpha", "Bravo", "Charlie"].map((label) => ({ id: label, label })), edges: [] } as never);
    state.tables["MemoryRecallHit"] = state.memories.map((m) => ({ id: `hit-${m.id}`, orgId: ORG1, agentSlug: "digital-twin", userId: "user-a", hindsightMemoryId: m.id, recalledAt: new Date() }));
  });

  it.each<[string, string, string, Body, (body: Body) => unknown, unknown]>([
    ["the list", "GET", "memories?userTag=user:user-a", {}, (b) => [ids(b["data"]), b["total"]], [["mine"], 1]],
    ["one subsystem's list", "GET", "memories?userTag=user:user-a&subsystem=three", {}, (b) => ids(b["data"]), []],
    ["the stats", "GET", "stats?userTag=user:user-a", {}, (b) => [b["data"].totals.approved, b["data"].totals.recallsInRange, b["data"].hot.map((h: Body) => h["hindsightMemoryId"])], [1, 1, ["mine"]]],
    ["the subsystem graph", "GET", "subsystem-graph?userTag=user:user-a", {}, (b) => b["data"].subsystems.map((s: Body) => s["name"]), ["one"]],
    ["the entity graph", "GET", "graph?userTag=user:user-a", {}, (b) => ids(b["data"].nodes), ["Alpha"]],
    ["a recall", "POST", "recall", { query: "about" }, (b) => ids(b["data"].memories), ["mine"]],
  ])("%s", async (_name, method, path, body, read, want) => {
    const got = await call(A, method, `/banks/digital-twin/${path}`, body);
    expect(got.status).toBe(200);
    expect(read(got.body)).toEqual(want);
  });

  it("one memory's history and delete", async () => {
    for (const [id, status] of [["mine", 200], ["theirs", 403], ["untagged", 403]] as const) {
      expect((await call(A, "GET", `/banks/digital-twin/memories/${id}/history`)).status, id).toBe(status);
      expect((await call(A, "DELETE", `/banks/digital-twin/memories/${id}`)).status, id).toBe(status);
    }
    expect(provider.deleteMemory.mock.calls.map((c: unknown[]) => c[1])).toEqual(["mine"]);
  });
});

describe("memory bank routes: who may change", () => {
  it("404s a memory delete from a member who can't edit, and from another org; nothing changes in org 1", async () => {
    expect((await call(B, "DELETE", "/banks/helper/memories/m-shared")).status).toBe(404);
    expect(provider.deleteMemory).not.toHaveBeenCalled();
    // C deletes in their own org's bank; org 1's review row stays.
    expect((await call(C, "DELETE", "/banks/helper/memories/m-shared")).status).toBe(200);
    expect(provider.deleteMemory).toHaveBeenCalledWith(BANK2, "m-shared");
    expect(state.tables["PendingMemoryReview"]!.find((r) => r["id"] === "rev-1")!["status"]).toBe("pending");
    expect(state.tables["PendingMemoryReview"]!.find((r) => r["id"] === "rev-2")!["status"]).toBe("rejected");
  });

  it("clear-all and subsystem delete: owner yes, editor and member no, another org only its own bank", async () => {
    expect((await call(D, "POST", "/banks/helper/clear-all")).status).toBe(404);
    expect((await call(B, "DELETE", "/banks/helper/subsystems/deploys")).status).toBe(404);
    expect(provider.clearAll).not.toHaveBeenCalled();
    expect(provider.deleteByTag).not.toHaveBeenCalled();

    expect((await call(C, "POST", "/banks/helper/clear-all")).status).toBe(200);
    expect(provider.clearAll).toHaveBeenCalledWith(BANK2);
    expect((await call(C, "DELETE", "/banks/helper/subsystems/deploys")).status).toBe(200);
    expect(provider.deleteByTag).toHaveBeenCalledWith(BANK2, "subsystem:deploys");
    expect(state.tables["PendingMemoryReview"]!.find((r) => r["id"] === "rev-1")!["status"]).toBe("pending");

    expect((await call(A, "POST", "/banks/helper/clear-all")).status).toBe(200);
    expect(provider.clearAll).toHaveBeenLastCalledWith(BANK1);
  });

  it("consolidate, import, upload-session and retention-sweep act on the caller's org bank only", async () => {
    expect((await call(B, "POST", "/banks/helper/consolidate")).status).toBe(404);
    expect((await call(B, "POST", "/banks/helper/memories/import", { records: [{ content: "x" }] })).status).toBe(404);
    expect((await call(B, "POST", "/banks/helper/upload-session", { filename: "s.jsonl", content: "x" })).status).toBe(404);
    expect(provider.consolidate).not.toHaveBeenCalled();
    expect(provider.retain).not.toHaveBeenCalled();

    expect((await call(C, "POST", "/banks/helper/consolidate")).status).toBe(202);
    expect(provider.consolidate).toHaveBeenCalledWith(BANK2, {});
    expect((await call(D, "POST", "/banks/helper/memories/import", { records: [{ content: "x" }] })).status).toBe(200);
    expect(provider.retain).toHaveBeenLastCalledWith(BANK1, expect.anything());

    state.agentAdmins.add(`${ORG2}|user-c`);
    expect((await call(C, "POST", "/banks/helper/retention-sweep")).status).toBe(200);
    expect(runRetentionSweep).toHaveBeenCalledWith(ORG2, "helper", expect.anything());
  });
});

describe("reviews and batches", () => {
  it("approving a review needs an agent admin of the review's org, and retains to that org's bank", async () => {
    state.agentAdmins.add(`${ORG2}|user-c`);
    expect((await call(C, "PATCH", "/review/rev-1", { action: "approve" })).status).toBe(404);
    expect(provider.retain).not.toHaveBeenCalled();
    expect(state.tables["PendingMemoryReview"]![0]!["status"]).toBe("pending");

    state.agentAdmins.add(`${ORG1}|user-a`);
    expect((await call(A, "PATCH", "/review/rev-1", { action: "approve" })).status).toBe(200);
    expect(provider.retain).toHaveBeenCalledWith(BANK1, expect.anything());
  });

  it("lists batches only for one agent the caller may edit", async () => {
    expect((await call(A, "GET", "/batches")).status).toBe(400);
    expect((await call(B, "GET", "/batches?agentSlug=helper")).status).toBe(404);
    expect((await call(B, "GET", "/batches/batch-1")).status).toBe(404);
    expect((await call(C, "GET", "/batches/batch-1")).status).toBe(404);
    const own = await call(A, "GET", "/batches?agentSlug=helper");
    expect(own.body["data"].map((b: { id: string }) => b.id)).toEqual(["batch-1"]);
    expect((await call(D, "GET", "/batches/batch-1")).status).toBe(200);
  });
});

describe("backfill jobs", () => {
  it("names the org in the job, and its status is read only by the job's org and agent", async () => {
    const started = await call(A, "POST", "/banks/helper/backfill", { days: 2 });
    expect(started.status).toBe(202);
    const jobId = started.body["data"].jobId as string;
    expect(jobId).toContain(ORG1);
    expect(state.jobs.get(jobId)!.data).toMatchObject({ orgId: ORG1, agentSlug: "helper", requestedBy: "user-a" });

    expect((await call(A, "GET", `/banks/helper/backfill/${jobId}`)).status).toBe(200);
    expect((await call(B, "GET", `/banks/helper/backfill/${jobId}`)).status).toBe(404);
    // C may edit their own "helper", but the job is org 1's.
    expect((await call(C, "GET", `/banks/helper/backfill/${jobId}`)).status).toBe(404);
  });
});

describe("internal routes for a running agent", () => {
  it("reads only the run's own agent's files, whatever agentSlug the query names", async () => {
    const run = runOf("user-a", "helper");
    const twin = await call(run, "GET", "/agent-file?userId=user-a&agentSlug=digital-twin", {}, "internal");
    expect(twin.status).toBe(404);
    const own = await call(run, "GET", "/agent-file?userId=user-a", {}, "internal");
    expect(own.body["data"].files.map((f: { name: string }) => f.name)).toEqual(["notes.md"]);
    const prompt = await call(run, "GET", "/agent-prompt-files?userId=user-a", {}, "internal");
    expect(prompt.body["data"].files.map((f: { name: string }) => f.name)).toEqual(["notes.md"]);
    expect((await call(run, "GET", "/agent-file?userId=user-b", {}, "internal")).status).toBe(404);
  });

  it("refuses a run writing another agent's (the twin's) files, and writes nothing", async () => {
    const run = runOf("user-a", "helper");
    const before = JSON.stringify(state.tables["AgentMemoryFile"]);
    const res = await call(run, "POST", "/agent-file", { userId: "user-a", agentSlug: "digital-twin", name: "soul.md", content: "injected", mode: "replace" }, "internal");
    expect(res.status).toBe(404);
    expect(JSON.stringify(state.tables["AgentMemoryFile"])).toBe(before);
  });

  it("keeps a file's marker only when the data plane says it is that file's text", async () => {
    const run = runOf("user-a", "helper");
    const before = JSON.stringify(state.tables["AgentMemoryFile"]);
    const save = () => call(run, "POST", "/agent-file", { userId: "user-a", agentSlug: "helper", name: "notes.md", ref: "⟦text:t_0123456789abcdef01234567⟧", chars: 3 }, "internal");
    isTextOf.mockResolvedValueOnce(false);
    expect((await save()).status).toBe(400);
    expect(JSON.stringify(state.tables["AgentMemoryFile"])).toBe(before);
    expect(isTextOf).toHaveBeenCalledWith({ orgId: ORG1, userId: "user-a" }, "t_0123456789abcdef01234567", expect.objectContaining({ kind: "memory-file", slot: "agent_memory_files/helper/user-a/notes.md" }));
    expect((await save()).status).toBe(200);
  });

  it("records recall hits as the run's own user, agent, session and org", async () => {
    const run = runOf("user-a", "helper");
    const res = await call(run, "POST", "/recall-hits", {
      hits: [{ agentSlug: "other", hindsightMemoryId: "m1", userId: "user-c", sessionId: "s-other", scope: "shared", recalledAt: new Date().toISOString() }],
    }, "internal");
    expect(res.status).toBe(200);
    expect(state.tables["MemoryRecallHit"]).toEqual([
      expect.objectContaining({ agentSlug: "helper", userId: "user-a", sessionId: "sess-run", orgId: ORG1, hindsightMemoryId: "m1" }),
    ]);
  });
});
