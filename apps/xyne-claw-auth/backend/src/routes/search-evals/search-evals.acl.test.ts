/**
 * Search evals by id: a sheet or run of another org is not found, and nothing runs on it. User A
 * (Search Eval access, org 1) owns the sheet; B is in org 1 without access; C has access in org 2.
 */
import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "../../acl/principal.js";

const state = vi.hoisted(() => ({
  sheets: [] as Array<{ id: string; orgId: string; permissionMode: string; asOfTimestamp: null; queries: unknown[]; name: string; description: null }>,
  runs: [] as Array<{ id: string; orgId: string; sheetId: string }>,
  access: new Set<string>(),
}));

vi.mock("../../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../../db.js", () => ({
  prisma: {
    searchEvalSheet: { findFirst: vi.fn(async ({ where }: { where: { id: string; orgId: string } }) => state.sheets.find((s) => s.id === where.id && s.orgId === where.orgId) ?? null) },
    searchEvalRun: { findFirst: vi.fn(async ({ where }: { where: { id: string; orgId: string } }) => state.runs.find((r) => r.id === where.id && r.orgId === where.orgId) ?? null) },
  },
}));
vi.mock("../../middleware/agent-acl.js", () => ({
  hasSearchEvalAccess: vi.fn(async (userId: string, orgId: string) => state.access.has(`${userId}|${orgId}`)),
}));
const repo = vi.hoisted(() => ({
  getSheet: vi.fn(async (id: string, orgId: string) => state.sheets.find((s) => s.id === id && s.orgId === orgId) ?? null),
  listSheets: vi.fn(async () => []),
  listRunsForSheet: vi.fn(async () => []),
  createRun: vi.fn(async () => ({ id: "run-new" })),
  getRunWithResults: vi.fn(async (id: string, orgId: string) => {
    const run = state.runs.find((r) => r.id === id && r.orgId === orgId);
    const sheet = run && state.sheets.find((s) => s.id === run.sheetId);
    return run && sheet ? { ...run, sheet, results: [], queriesScored: null, status: "completed" } : null;
  }),
}));
vi.mock("../../repositories/index.js", async () => ({
  toTopResults: (await vi.importActual<typeof import("../../repositories/searchEvalRepository.js")>("../../repositories/searchEvalRepository.js")).toTopResults,
  searchEvalRepository: repo,
  computeSearchEvalSummary: () => ({}),
  toMetricsSummary: () => ({}),
}));
const enqueue = vi.hoisted(() => vi.fn(async () => "job-1"));
vi.mock("../../queue/search-eval-run-queue.js", () => ({ enqueueSearchEvalRun: enqueue, getSearchEvalRunStatus: vi.fn(async () => null) }));
vi.mock("../../lib/spaces-db.js", () => ({ requestWorkspaceHint: () => undefined }));
vi.mock("exceljs", () => ({ default: { Workbook: class {} } }));

const { searchEvalsRouter } = await import("./index.js");
const { runAs } = await import("../../acl/principal.js");

const A: Principal = { kind: "user", userId: "user-a", ids: ["user-a"], orgId: "org-1" };
const B: Principal = { kind: "user", userId: "user-b", ids: ["user-b"], orgId: "org-1" };
const C: Principal = { kind: "user", userId: "user-c", ids: ["user-c"], orgId: "org-2" };

function call(p: Principal, method: string, url: string, body: unknown = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    let status = 200;
    const req = { method, url, originalUrl: url, headers: {}, body, query: {} } as unknown as Request;
    const res = {
      status(code: number) { status = code; return this; },
      setHeader() { return this; },
      json(payload: Record<string, unknown>) { resolve({ status, body: payload }); return this; },
    } as unknown as Response;
    runAs(p, () => (searchEvalsRouter as unknown as { handle: (q: Request, s: Response, n: (e?: unknown) => void) => void })
      .handle(req, res, (err?: unknown) => (err ? reject(err) : resolve({ status: 404, body: {} }))));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  state.sheets = [{ id: "sheet-1", orgId: "org-1", permissionMode: "without", asOfTimestamp: null, queries: [], name: "s", description: null }];
  state.runs = [{ id: "run-1", orgId: "org-1", sheetId: "sheet-1" }];
  state.access = new Set(["user-a|org-1", "user-c|org-2"]);
});

describe("search evals are the org's own", () => {
  it("serves the org's sheet and run to someone with access", async () => {
    expect((await call(A, "GET", "/sheets/sheet-1")).status).toBe(200);
    expect(repo.getSheet).toHaveBeenCalledWith("sheet-1", "org-1");
    expect((await call(A, "GET", "/runs/run-1")).status).toBe(200);
    expect(repo.getRunWithResults).toHaveBeenCalledWith("run-1", "org-1");
  });

  for (const [who, p] of [["a same-org user without access", B], ["another org's evaluator", C]] as const) {
    it(`hides the sheet, its runs and run results from ${who}`, async () => {
      for (const [method, url] of [["GET", "/sheets/sheet-1"], ["GET", "/sheets/sheet-1/runs"], ["POST", "/sheets/sheet-1/runs"], ["GET", "/runs/run-1"], ["GET", "/runs/run-1/export"]]) {
        expect((await call(p, method!, url!)).status, `${method} ${url}`).toBe(404);
      }
      expect(repo.getSheet).not.toHaveBeenCalled();
      expect(repo.getRunWithResults).not.toHaveBeenCalled();
      expect(repo.createRun).not.toHaveBeenCalled();
      expect(enqueue).not.toHaveBeenCalled();
    });
  }

  it("shows each result's ids, rank and score, whatever else an older row holds", async () => {
    repo.getRunWithResults.mockResolvedValueOnce({
      id: "run-1", orgId: "org-1", sheetId: "sheet-1", queriesScored: null, status: "completed",
      sheet: { ...state.sheets[0]!, queries: [{ id: "q1", query: "launch date", goldAnswer: null, goldId: "m1" }] },
      results: [{
        queryId: "q1", hit: true, rank: 1, debug: [],
        topResults: [{ id: "m1", xyneId: null, messageId: "m1", conversationId: "c1", relevanceScore: 0.5, snippet: "we launch on Friday", raw: { title: "Launch", context: "we launch on Friday" } }],
      }],
    } as never);
    const { body } = await call(A, "GET", "/runs/run-1");
    expect((body["rows"] as Array<Record<string, unknown>>)[0]).toMatchObject({ hit: true, rank: 1 });
    expect((body["rows"] as Array<Record<string, unknown>>)[0]!["topResults"]).toEqual([
      { rank: 1, id: "m1", xyneId: null, messageId: "m1", conversationId: "c1", relevanceScore: 0.5 },
    ]);
  });

  it("starts a run as the requester in their org, and the job carries that org", async () => {
    expect((await call(A, "POST", "/sheets/sheet-1/runs", { queryType: [] })).status).toBe(200);
    expect(repo.createRun).toHaveBeenCalledWith(expect.objectContaining({ orgId: "org-1", createdBy: "user-a" }));
    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ userId: "user-a", orgId: "org-1" }));
  });

  it("refuses a person with no org", async () => {
    const noOrg: Principal = { kind: "user", userId: "user-a", ids: ["user-a"], orgId: undefined };
    expect((await call(noOrg, "GET", "/sheets")).status).toBe(404);
  });
});
