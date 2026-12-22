/**
 * Canvas relays act for their own caller only: the signed-in person, the person (or the run) a
 * Spaces host token names, or the run generating that canvas.
 */
import type { NextFunction, Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "../acl/principal.js";

const m = vi.hoisted(() => ({ read: vi.fn(), fill: vi.fn(), report: vi.fn(), runs: new Map<string, string>() }));

vi.mock("../services/canvasContent.js", () => ({
  CanvasFailure: class CanvasFailure extends Error {},
  editCanvasMarkdown: vi.fn(),
  fillDeskCanvas: m.fill,
  readCanvasMarkdown: m.read,
  reportDeskCanvasStatus: m.report,
}));
vi.mock("./attachments.js", () => ({ forwardAttachmentIngest: vi.fn() }));
// A host token is "token-<spaces id>", or "run|<spaces id>|<session>" for a run's call
// (lib/spaces-request-auth.ts mints and checks the real ones).
vi.mock("../lib/spaces-request-auth.js", () => ({
  verifySpacesHostToken: (token: unknown) => {
    if (typeof token !== "string") return undefined;
    if (token.startsWith("token-")) return { user: token.slice("token-".length), ws: "ws-1" };
    const [kind, user, run] = token.split("|");
    return kind === "run" && user && run ? { user, ws: "ws-1", run } : undefined;
  },
}));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({ get: async () => null, set: async () => "OK" }) } }));
vi.mock("../lib/users-jit.js", () => ({
  resolveClawUserIdForSpacesIdentity: vi.fn(async (spacesId: string) => (spacesId === "spaces-a" ? "user-a" : undefined)),
}));
vi.mock("../acl/identity.js", () => ({
  userPrincipal: async (userId: string, orgId: string | undefined, extra: string[]) => ({ kind: "user", userId, ids: [userId, ...extra], orgId: orgId ?? "org-1" }),
  // s-app is the agent's own run (its bot calls Spaces); it has no Claw user.
  storedRunPrincipal: async (sid: string) =>
    sid === "s-app" ? { kind: "run", userId: "agent", ids: ["agent"], orgId: "org-1", sessionId: sid, agentSlug: "desk" } : undefined,
}));
vi.mock("../middleware/require-auth.js", () => ({ requireResultToken: () => (_q: Request, _s: Response, n: NextFunction) => n() }));
vi.mock("../db.js", () => ({
  prisma: { agentRun: { findUnique: vi.fn(async ({ where }: { where: { sessionId: string } }) => (m.runs.has(where.sessionId) ? { canvasConversationId: m.runs.get(where.sessionId) } : null)) } },
}));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

const { canvasSdkRouter, deskCanvasCallbackRouter, spacesToolsRelayRouter } = await import("./canvas-internal.js");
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
  m.read.mockResolvedValue({ id: "cv-1", title: "t", markdown: "m", url: "u" });
  m.fill.mockResolvedValue({ persisted: true });
  m.report.mockResolvedValue(undefined);
  m.runs = new Map([["s-1", "desk-canvas-cv-1"], ["s-2", "desk-canvas-cv-2"]]);
});

describe("GET /canvases/:canvasId/markdown", () => {
  it("reads as the signed-in person's own Spaces id", async () => {
    expect((await call(canvasSdkRouter, "/:canvasId/markdown", userA, { params: { canvasId: "cv-1" }, headers: { "x-spaces-user-id": "spaces-a" } })).status).toBe(200);
    expect(m.read).toHaveBeenCalledWith("cv-1", "spaces-a");
  });

  it("never as an id that isn't the caller's", async () => {
    expect((await call(canvasSdkRouter, "/:canvasId/markdown", userA, { params: { canvasId: "cv-1" }, headers: { "x-spaces-user-id": "spaces-b" } })).status).toBe(401);
    expect(m.read).not.toHaveBeenCalled();
  });
});

describe("POST /internal/desk-canvas/callback/:canvasId", () => {
  it("lets the run generating the canvas fill it", async () => {
    expect((await call(deskCanvasCallbackRouter, "/callback/:canvasId", runOf("s-1"), { params: { canvasId: "cv-1" }, body: { sessionId: "s-1", result: "# done" } })).status).toBe(200);
    expect(m.fill).toHaveBeenCalledWith("cv-1", "# done");
  });

  it("refuses another run, or the runtime with no run, and fills nothing", async () => {
    expect((await call(deskCanvasCallbackRouter, "/callback/:canvasId", runOf("s-2"), { params: { canvasId: "cv-1" }, body: { sessionId: "s-2", result: "x" } })).status).toBe(404);
    expect((await call(deskCanvasCallbackRouter, "/callback/:canvasId", { kind: "service", name: "xyne-claw" }, { params: { canvasId: "cv-1" }, body: { result: "x" } })).status).toBe(403);
    expect(m.fill).not.toHaveBeenCalled();
  });
});

describe("POST /internal/spaces-tools/canvas/read (the MCP service's host relay)", () => {
  const relay = (token: string | undefined, userId: string) =>
    call(spacesToolsRelayRouter, "/canvas/read", { kind: "service", name: "xyne-claw" }, {
      method: "POST",
      headers: token ? { "x-claw-spaces-host-token": token } : {},
      body: { canvasId: "cv-1", userId },
    });

  it("reads as the person the host token names", async () => {
    expect((await relay("token-spaces-a", "spaces-a")).status).toBe(200);
    expect(m.read).toHaveBeenCalledWith("cv-1", "spaces-a", undefined);
  });

  it("acts as the run a token names, for an agent's own run whose bot has no Claw user", async () => {
    expect((await relay("run|bot-desk|s-app", "bot-desk")).status).toBe(200);
    expect(m.read).toHaveBeenCalledWith("cv-1", "bot-desk", undefined);
  });

  it("refuses a run token for a run that doesn't exist, or for another Spaces user than its own", async () => {
    expect((await relay("run|bot-desk|s-gone", "bot-desk")).status).toBe(403);
    expect((await relay("run|bot-desk|s-app", "spaces-a")).status).toBe(403);
    expect(m.read).not.toHaveBeenCalled();
  });

  it("refuses a token for someone with no Claw user, a missing token, and another person's userId", async () => {
    expect((await relay("token-spaces-x", "spaces-x")).status).toBe(403);
    expect((await relay(undefined, "spaces-a")).status).toBe(403);
    expect((await relay("token-spaces-a", "spaces-b")).status).toBe(403);
    expect(m.read).not.toHaveBeenCalled();
  });
});
