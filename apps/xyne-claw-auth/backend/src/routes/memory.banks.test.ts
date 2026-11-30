/** Memory routes read and write the bank memoryBanks.ts resolves for the request. */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

const m = vi.hoisted(() => ({
  bankId: vi.fn(),
  groupBy: vi.fn(async () => []),
  listMemories: vi.fn(),
  retain: vi.fn(),
  ensureBank: vi.fn(async () => undefined),
  review: { findUnique: vi.fn(), update: vi.fn() },
}));

vi.mock("xyne-claw-shared", async (orig) => ({
  ...(await orig<typeof import("xyne-claw-shared")>()),
  getMemoryProvider: () => ({ name: "hindsight", listMemories: m.listMemories, retain: m.retain, ensureBank: m.ensureBank }),
}));
vi.mock("../db.js", () => ({
  prisma: {
    memoryRecallHit: { groupBy: m.groupBy },
    pendingMemoryReview: m.review,
    agent: { findFirst: vi.fn(async () => null) },
  },
}));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  createTraceId: () => "trace",
}));
vi.mock("../repositories/index.js", () => ({ agentRepository: { findBySlug: vi.fn() } }));
vi.mock("../middleware/require-auth.js", () => ({
  requireAuth: (_q: unknown, _s: unknown, next: () => void) => next(),
  requireUserAuth: (_q: unknown, _s: unknown, next: () => void) => next(),
}));
vi.mock("../lib/service-assertion.js", () => ({ callerService: () => undefined }));
vi.mock("../lib/users-jit.js", () => ({ resolveClawUserIdForSpacesIdentity: vi.fn() }));
vi.mock("../middleware/agent-acl.js", () => ({
  isClawAdmin: async () => false,
  requireClawAdmin: (_q: unknown, _s: unknown, next: () => void) => next(),
  getAgentEditAccess: vi.fn(),
  getOrgId: (req: Request) => req.headers["x-org-id"] as string | undefined,
  getRequesterId: (req: Request) => req.headers["x-user-id"] as string | undefined,
}));
vi.mock("../middleware/pin-user-id-param.js", () => ({ matchesAuthenticatedUserId: () => false }));
vi.mock("../services/memoryCronService.js", () => ({
  curateApprovedTranscript: vi.fn(),
  persistSubsystemReviews: vi.fn(),
  readSessionTranscript: vi.fn(),
}));
vi.mock("../services/sessionCurator.js", () => ({
  classifySessionSubsystemForBank: vi.fn(),
  distillSessionFile: vi.fn(),
  parseSessionFile: vi.fn(),
}));
vi.mock("../queue/agent-backfill-queue.js", () => ({ enqueueAgentBackfill: vi.fn(), getAgentBackfillQueue: vi.fn() }));
vi.mock("../services/memoryRetentionService.js", () => ({ runRetentionSweep: vi.fn() }));
vi.mock("../services/agentMemoryFiles.js", () => ({
  getPromptFiles: vi.fn(),
  getCandidatePromptFiles: vi.fn(),
  getFile: vi.fn(),
  listFiles: vi.fn(),
  upsertFile: vi.fn(),
  MAX_FILE_CHARS: 1000,
  MEMORY_FILE_NAME_RE: /^[a-z]+$/,
}));
vi.mock("../services/twinMemoryBank.js", () => ({
  ensureTwinBank: vi.fn(),
  twinObservationScopes: (u: string) => [[`user:${u}`]],
  VERBATIM_IMPORT_STRATEGY: "verbatim",
}));
vi.mock("../services/memoryBanks.js", () => ({
  agentMemoryBankId: m.bankId,
  memoryScopeFor: vi.fn(),
  userMemoryBankId: vi.fn(),
}));

import { memoryRouter } from "./memory.js";

type Handler = (req: Request, res: Response) => Promise<void>;
type Route = { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Handler }> };
const routes = (memoryRouter as unknown as { stack: Array<{ route?: Route }> }).stack.flatMap((l) => (l.route ? [l.route] : []));
function handler(method: string, path: string): Handler {
  const route = routes.find((r) => r.path === path && r.methods[method]);
  if (!route) throw new Error(`no route ${method} ${path}`);
  return route.stack[route.stack.length - 1]!.handle;
}

function call(method: string, path: string, req: Partial<Request>) {
  const out: { status: number; body?: unknown } = { status: 200 };
  const res = {
    status(code: number) { out.status = code; return res; },
    json(body: unknown) { out.body = body; return res; },
  } as unknown as Response;
  return handler(method, path)({ query: {}, headers: {}, params: {}, ...req } as Request, res).then(() => out);
}

afterEach(() => vi.clearAllMocks());

describe("GET /banks/:agentSlug/memories", () => {
  it("lists the agent's bank in the caller's org", async () => {
    m.bankId.mockResolvedValue("org:org1:agent:a1");
    m.listMemories.mockResolvedValue({ memories: [], total: 0 });

    const out = await call("get", "/banks/:agentSlug/memories", {
      params: { agentSlug: "my-agent" },
      query: { search: "deploy" },
      headers: { "x-user-id": "u1", "x-org-id": "org1" },
    });

    expect(m.bankId).toHaveBeenCalledWith("org1", "my-agent", "u1");
    expect(m.listMemories).toHaveBeenCalledWith("org:org1:agent:a1", { limit: 50, offset: 0, search: "deploy" });
    expect(out.body).toEqual({ success: true, data: [], total: 0, limit: 50, offset: 0, provider: "hindsight" });
  });

  it("reads the requester's own bank for the twin and still filters by their tag", async () => {
    m.bankId.mockResolvedValue("org:org1:user:u1");
    m.listMemories.mockResolvedValue({
      memories: [
        { id: "mine", content: "a", tags: ["user:u1"] },
        { id: "theirs", content: "b", tags: ["user:u2"] },
      ],
    });

    const out = await call("get", "/banks/:agentSlug/memories", {
      params: { agentSlug: "digital-twin" },
      query: { userTag: "user:u1" },
      headers: { "x-user-id": "u1", "x-org-id": "org1" },
    });

    expect(m.bankId).toHaveBeenCalledWith("org1", "digital-twin", "u1");
    expect(m.listMemories.mock.calls[0]![0]).toBe("org:org1:user:u1");
    expect((out.body as { data: Array<{ id: string }> }).data.map((d) => d.id)).toEqual(["mine"]);
  });
});

describe("PATCH /review/:id", () => {
  const review = {
    id: "r1", agentSlug: "my-agent", orgId: "org1", userId: null, status: "pending",
    subsystem: null, sessionId: null, content: "fact", curatorConfidence: null, action: "create",
  };

  it("retains an approved review into its agent's bank", async () => {
    m.review.findUnique.mockResolvedValue(review);
    m.bankId.mockResolvedValue("org:org1:agent:a1");
    m.retain.mockResolvedValue([{ id: "m1", content: "fact", tags: [] }]);

    await call("patch", "/review/:id", { params: { id: "r1" }, body: { action: "approve" } });

    expect(m.bankId).toHaveBeenCalledWith("org1", "my-agent", null);
    expect(m.retain).toHaveBeenCalledWith("org:org1:agent:a1", expect.any(Array));
  });

  it("answers 502 and leaves the review pending when the retain fails", async () => {
    m.review.findUnique.mockResolvedValue(review);
    m.bankId.mockResolvedValue("org:org1:agent:a1");
    m.retain.mockRejectedValue(new Error("down"));

    const out = await call("patch", "/review/:id", { params: { id: "r1" }, body: { action: "approve" } });

    expect(out.status).toBe(502);
    expect(m.review.update).not.toHaveBeenCalled();
  });
});
