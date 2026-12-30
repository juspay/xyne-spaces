import { randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ config: {} as Record<string, unknown>, findRun: vi.fn() }));
m.config["sessionSigningKey"] = randomBytes(32);
vi.mock("../config.js", () => ({ CONFIG: m.config }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../db.js", () => ({
  prisma: {
    agentRun: { findUnique: m.findRun },
    user: { findUnique: vi.fn(async () => ({ orgId: "org-1" })) },
    orgMember: { findUnique: vi.fn(async () => null) },
  },
}));
vi.mock("./service-assertion.js", () => ({ authenticateCaller: vi.fn(async () => "xyne-claw") }));
vi.mock("./users-jit.js", () => ({ userIdAliasesFor: async (id: string) => [id], ensureUserExists: vi.fn(), resolveClawUserIdForSpacesIdentity: vi.fn() }));

const { ENDED_GRACE_MS, NO_ROW_MS, runEnded, runFinished } = await import("./run-ended.js");
const { mintSessionToken, refreshRunToken, verifySessionToken } = await import("./session-tokens.js");
const { requireAgentRun, requireAgentRunOrEnded, requireResultToken } = await import("../middleware/require-auth.js");
const { requireSessionToken } = await import("../middleware/require-session-token.js");

type Gate = (req: Request, res: Response, next: () => void) => unknown;
let n = 0;
const sid = () => `run-${++n}`; // its own per test: answers are cached by session
const HOUR = 3600_000;
const finished = (agoMs: number, status = "completed") => ({ status, completedAt: new Date(Date.now() - agoMs) });

/** A 6 h run token first issued `agoMs` ago. */
function token(sessionId: string, agoMs = HOUR, over: Partial<Parameters<typeof mintSessionToken>[0]> = {}): string {
  vi.useFakeTimers({ now: Date.now() - agoMs, toFake: ["Date"] });
  try {
    return mintSessionToken({ sessionId, userId: "user-a", agentSlug: "helper", ttlSeconds: 6 * 3600, ...over });
  } finally {
    vi.useRealTimers();
  }
}

/** The gate's answer: "next", the status it refused with, or the error it passed on. */
function through(gate: Gate, raw: string, sessionId: string): Promise<string | number> {
  return new Promise((resolve) => {
    const res = { locals: {}, setHeader: vi.fn(), status: (code: number) => ({ json: () => resolve(code) }) } as unknown as Response;
    const req = { method: "POST", url: "/", path: "/", params: { sessionId }, query: {}, body: {}, headers: { "x-session-token": raw, authorization: `Bearer ${raw}` } } as unknown as Request;
    Promise.resolve(gate(req, res, ((err?: Error) => resolve(err ? err.message : "next")) as () => void)).catch((err: Error) => resolve(`threw ${err.message}`));
  });
}

beforeEach(() => { m.findRun.mockReset(); });

describe.each<[string, Gate]>([["requireAgentRun", requireAgentRun as Gate], ["requireSessionToken", requireSessionToken as Gate]])("%s", (_name, gate) => {
  it("takes a run's token while it runs or finished within the grace", async () => {
    for (const row of [{ status: "running", completedAt: null }, finished(ENDED_GRACE_MS / 2)]) {
      const id = sid();
      m.findRun.mockResolvedValue(row);
      expect(await through(gate, token(id), id)).toBe("next");
    }
  });

  it("takes a token whose run has no row only for a while after its first was issued", async () => {
    m.findRun.mockResolvedValue(null);
    const fresh = sid();
    expect(await through(gate, token(fresh, NO_ROW_MS - 60_000), fresh)).toBe("next");
    const old = sid();
    const raw = token(old);
    expect(await through(gate, raw, old)).toBe(401);
    const refreshed = refreshRunToken(raw, old);
    if (!("token" in refreshed)) throw new Error(refreshed.refused);
    expect(await through(gate, refreshed.token, old)).toBe(401);
  });

  it("refuses it once the run finished longer ago, however it ended", async () => {
    for (const status of ["completed", "failed", "cancelled"]) {
      const id = sid();
      m.findRun.mockResolvedValue(finished(ENDED_GRACE_MS + 60_000, status));
      expect(await through(gate, token(id), id)).toBe(401);
    }
  });
});

describe("an ended run", () => {
  it("still delivers its result, and the finish of an agent it called", async () => {
    const id = sid();
    m.findRun.mockResolvedValue(finished(HOUR / 2));
    expect(await through(requireResultToken(() => id) as Gate, token(id), id)).toBe("next");
    expect(await through(requireAgentRunOrEnded as Gate, token(id), id)).toBe("next");
    expect(await through(requireAgentRun as Gate, token(id), id)).toBe(401);
  });

  it("is ended for a refreshed token and for an agent called just before the end", async () => {
    const id = sid();
    m.findRun.mockResolvedValue(finished(HOUR / 2));
    const first = token(id);
    const refreshed = refreshRunToken(first, id);
    if (!("token" in refreshed)) throw new Error(refreshed.refused);
    expect(await through(requireAgentRun as Gate, refreshed.token, id)).toBe(401);
    const run = verifySessionToken(first);
    if (typeof run === "string") throw new Error(run);
    const callee = token(id, HOUR / 2 - 60_000, { callee: true, runIssuedAt: run.iat });
    expect(await through(requireSessionToken as Gate, callee, id)).toBe(401);
  });

  it("does not end a later attempt under the same session id", async () => {
    const id = sid();
    m.findRun.mockResolvedValue(finished(HOUR));
    expect(await through(requireAgentRun as Gate, token(id, 60_000), id)).toBe("next");
  });

  it("is not guessed at when the database can't say", async () => {
    const id = sid();
    m.findRun.mockRejectedValue(new Error("db down"));
    expect(await through(requireAgentRun as Gate, token(id), id)).toBe(503);
    expect(await through(requireSessionToken as Gate, token(id), id)).toBe("db down");
  });

  it("is looked up once for many calls", async () => {
    const id = sid();
    m.findRun.mockResolvedValue({ status: "running", completedAt: null });
    for (let i = 0; i < 5; i++) await runEnded({ sid: id, iat: 1 });
    expect(m.findRun).toHaveBeenCalledTimes(1);
  });
});

describe("a run with no row", () => {
  it("is looked up again, so a row written later counts", async () => {
    const id = sid();
    m.findRun.mockResolvedValueOnce(null).mockResolvedValue({ status: "running", completedAt: null });
    expect(await runEnded({ sid: id, iat: 1 })).toBe(true);
    expect(await runEnded({ sid: id, iat: 1 })).toBe(false);
  });

  it("is finished for a pod only once its token is old", async () => {
    m.findRun.mockResolvedValue(null);
    const now = Math.floor(Date.now() / 1000);
    expect([await runFinished(sid(), now), await runFinished(sid(), now - HOUR / 1000)]).toEqual([false, true]);
  });
});

describe("runFinished", () => {
  it("is true at once, without the grace or a cached answer, but not for a later attempt", async () => {
    const id = sid();
    const issued = Math.floor((Date.now() - HOUR) / 1000);
    m.findRun.mockResolvedValue({ status: "running", completedAt: null });
    expect([await runEnded({ sid: id, iat: issued }), await runFinished(id, issued)]).toEqual([false, false]);
    m.findRun.mockResolvedValue(finished(1_000));
    expect(await runFinished(id, issued)).toBe(true);
    expect(await runFinished(id, Math.floor(Date.now() / 1000))).toBe(false);
  });
});
