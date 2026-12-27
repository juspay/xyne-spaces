/** Only the run generating a canvas fills it. */
import type { NextFunction, Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "../acl/principal.js";

const m = vi.hoisted(() => ({ fill: vi.fn(), runs: new Map<string, string>() }));

vi.mock("../lib/desk-canvas-callback.js", () => ({ handleDeskCanvasCallback: m.fill }));
vi.mock("../middleware/require-auth.js", () => ({ requireResultToken: () => (_q: Request, _s: Response, n: NextFunction) => n() }));
vi.mock("../db.js", () => ({
  prisma: { agentRun: { findUnique: vi.fn(async ({ where }: { where: { sessionId: string } }) => (m.runs.has(where.sessionId) ? { canvasConversationId: m.runs.get(where.sessionId) } : null)) } },
}));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

const { deskCanvasCallbackRouter } = await import("./canvas-internal.js");
const { runAs } = await import("../acl/principal.js");

type Handle = (req: Request, res: Response, next: NextFunction) => unknown;
type Layer = { route?: { path: string; stack: Array<{ handle: Handle }> } };

function call(router: unknown, path: string, p: Principal, req: Partial<Request>) {
  const handles = (router as { stack: Layer[] }).stack.find((l) => l.route?.path === path)!.route!.stack.map((l) => l.handle);
  return new Promise<{ status: number; body: unknown }>((resolve) => {
    let status = 200;
    const res = { locals: {}, status: (c: number) => ((status = c), res), json: (b: unknown) => (resolve({ status, body: b }), res) } as unknown as Response;
    const r = { method: "GET", headers: {}, query: {}, params: {}, body: {}, ...req } as Request;
    const step = (i: number) => (err?: unknown) => {
      if (err) return resolve({ status: (err as { status?: number }).status ?? 500, body: undefined });
      Promise.resolve(handles[i]!(r, res, step(i + 1))).catch((e) => step(handles.length)(e));
    };
    runAs(p, () => step(0)());
  });
}

const userA: Principal = { kind: "user", userId: "user-a", ids: ["user-a", "spaces-a"], orgId: "org-1" };
const runOf = (sessionId: string): Principal => ({ kind: "run", userId: "user-a", ids: ["user-a"], orgId: "org-1", sessionId, agentSlug: "desk" });

beforeEach(() => {
  vi.clearAllMocks();
  m.fill.mockResolvedValue({ persisted: true });
  m.runs = new Map([["s-1", "desk-canvas-cv-1"], ["s-2", "desk-canvas-cv-2"]]);
});

describe("POST /internal/desk-canvas/callback/:canvasId", () => {
  it("lets the run generating the canvas fill it", async () => {
    expect((await call(deskCanvasCallbackRouter, "/callback/:canvasId", runOf("s-1"), { params: { canvasId: "cv-1" }, query: { runId: "r-1" }, body: { sessionId: "s-1", result: "# done" } })).status).toBe(200);
    expect(m.fill).toHaveBeenCalledWith("cv-1", { sessionId: "s-1", result: "# done" }, "r-1");
  });

  it("refuses another run, or the runtime with no run, and fills nothing", async () => {
    expect((await call(deskCanvasCallbackRouter, "/callback/:canvasId", runOf("s-2"), { params: { canvasId: "cv-1" }, body: { sessionId: "s-2", result: "x" } })).status).toBe(404);
    expect((await call(deskCanvasCallbackRouter, "/callback/:canvasId", { kind: "service", name: "xyne-claw" }, { params: { canvasId: "cv-1" }, body: { result: "x" } })).status).toBe(403);
    expect(m.fill).not.toHaveBeenCalled();
  });
});
