/**
 * The Spaces host relay with real host tokens (lib/spaces-request-auth.ts mints and verifies them):
 * a token naming a run (a /sessions/:sessionId/mcp/call dispatch) acts as that run; a token naming
 * none (an approved Flow card's write, whose user token is kept under `flow-action:<messageId>`)
 * acts as the token's person. A `run` that is no run's session id is refused.
 */
import type { NextFunction, Request, Response } from "express";
import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SPACES_HOST_TOKEN_HEADER } from "xyne-claw-shared/mcp/protocol";

const m = vi.hoisted(() => ({ read: vi.fn(), edit: vi.fn(), seen: [] as unknown[], stored: [] as string[] }));

vi.mock("../config.js", () => ({ CONFIG: { actionSigningKey: randomBytes(32).toString("hex") } }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({ get: async () => null, set: async () => "OK" }) } }));
vi.mock("../lib/spaces-db.js", () => ({ getWorkspaceIdForUser: vi.fn(async () => null) }));
vi.mock("../services/canvasContent.js", async () => {
  const { currentPrincipal } = await import("../acl/principal.js");
  return {
    CanvasFailure: class CanvasFailure extends Error {},
    readCanvasMarkdown: (...args: unknown[]) => (m.seen.push(currentPrincipal()), m.read(...args)),
    editCanvasMarkdown: (...args: unknown[]) => (m.seen.push(currentPrincipal()), m.edit(...args)),
  };
});
vi.mock("./attachments.js", () => ({ forwardAttachmentIngest: vi.fn() }));
vi.mock("../lib/users-jit.js", () => ({
  resolveClawUserIdForSpacesIdentity: vi.fn(async (spacesId: string) => (spacesId === "spaces-a" ? "user-a" : undefined)),
}));
vi.mock("../acl/identity.js", () => ({
  userPrincipal: async (userId: string, orgId: string | undefined, extra: string[]) => ({ kind: "user", userId, ids: [userId, ...extra], orgId: orgId ?? "org-1" }),
  // Only a real run's session has an AgentRun row.
  storedRunPrincipal: async (sid: string) => {
    m.stored.push(sid);
    return sid === "sess-1" ? { kind: "run", userId: "user-a", ids: ["user-a", "spaces-a"], orgId: "org-1", sessionId: sid, agentSlug: "desk" } : undefined;
  },
}));
vi.mock("../middleware/require-auth.js", () => ({ requireResultToken: () => (_q: Request, _s: Response, n: NextFunction) => n() }));
vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

const { mintSpacesHostToken, verifySpacesHostToken } = await import("../lib/spaces-request-auth.js");
const { spacesToolsRelayRouter } = await import("./canvas-internal.js");
const { runAs } = await import("../acl/principal.js");

type Handle = (req: Request, res: Response, next: NextFunction) => unknown;
type Layer = { route?: { path: string; stack: Array<{ handle: Handle }> } };

/** A relay call as the MCP service makes it: a service principal and the dispatch's host token. */
function relay(path: string, token: string, body: Record<string, unknown>) {
  const handles = (spacesToolsRelayRouter as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === path)!.route!.stack.map((l) => l.handle);
  return new Promise<{ status: number; body: unknown }>((resolve) => {
    let status = 200;
    const res = { locals: {}, status: (c: number) => ((status = c), res), json: (b: unknown) => (resolve({ status, body: b }), res) } as unknown as Response;
    const r = { method: "POST", headers: { [SPACES_HOST_TOKEN_HEADER]: token }, query: {}, params: {}, body } as unknown as Request;
    const step = (i: number) => (err?: unknown) => {
      if (err) return resolve({ status: (err as { status?: number }).status ?? 500, body: undefined });
      Promise.resolve(handles[i]!(r, res, step(i + 1))).catch((e) => step(handles.length)(e));
    };
    runAs({ kind: "service", name: "xyne-claw" }, () => step(0)());
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.seen = [];
  m.stored = [];
  m.read.mockResolvedValue({ id: "cv-1", title: "t", markdown: "m", url: "u" });
  m.edit.mockResolvedValue({ persisted: true, id: "cv-1" });
});

describe("Spaces host relay, real host tokens", () => {
  it("mints and verifies a token carrying its run", () => {
    const token = mintSpacesHostToken({ user: "spaces-a", ws: "ws-1", server: "xyne-spaces", run: "sess-1" });
    expect(verifySpacesHostToken(token, "canvas-read")).toMatchObject({ user: "spaces-a", ws: "ws-1", run: "sess-1" });
    expect(verifySpacesHostToken(`${token}x`, "canvas-read")).toBeUndefined();
  });

  it("acts as the run a token names", async () => {
    const token = mintSpacesHostToken({ user: "spaces-a", ws: "ws-1", server: "xyne-spaces", run: "sess-1" });
    expect((await relay("/canvas/read", token, { canvasId: "cv-1", userId: "spaces-a" })).status).toBe(200);
    expect(m.stored).toEqual(["sess-1"]);
    expect(m.seen).toEqual([expect.objectContaining({ kind: "run", sessionId: "sess-1" })]);
  });

  it("an approved Flow card's canvas write (a token with no run) runs as the token's person", async () => {
    const token = mintSpacesHostToken({ user: "spaces-a", ws: "ws-1", server: "xyne-spaces" });
    expect((await relay("/canvas/edit", token, { canvasId: "cv-1", userId: "spaces-a", markdown: "# done" })).status).toBe(200);
    expect(m.edit).toHaveBeenCalledWith("cv-1", "spaces-a", expect.objectContaining({ markdown: "# done" }));
    expect(m.stored).toEqual([]);
    expect(m.seen).toEqual([expect.objectContaining({ kind: "user", userId: "user-a" })]);
  });

  it("refuses a token whose run is no run's session (a Flow card's token key, say)", async () => {
    const token = mintSpacesHostToken({ user: "spaces-a", ws: "ws-1", server: "xyne-spaces", run: "flow-action:msg-1" });
    expect((await relay("/canvas/edit", token, { canvasId: "cv-1", userId: "spaces-a", markdown: "x" })).status).toBe(403);
    expect(m.edit).not.toHaveBeenCalled();
  });
});
