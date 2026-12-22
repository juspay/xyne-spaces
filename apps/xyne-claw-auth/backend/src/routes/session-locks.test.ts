/** A run locks its own session only; any other caller or session is refused before Redis is touched. */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Request, type Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "../acl/principal.js";

const { locks, evals } = vi.hoisted(() => ({ locks: new Map<string, string>(), evals: [] as unknown[][] }));
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      set: async (k: string, v: string, px: string, ttl: number, nx: string) => {
        if (px !== "PX" || !(ttl > 0)) throw new Error("a lock must expire");
        if (nx === "NX" && locks.has(k)) return null;
        locks.set(k, v);
        return "OK";
      },
      eval: async (script: string, _n: number, k: string, holder: string, ...more: unknown[]) => {
        evals.push([holder, ...more]);
        // As the script does: the holder is checked only if it compares them.
        if (script.includes("redis.call('get', KEYS[1]) == ARGV[1]") && locks.get(k) !== holder) return 0;
        if (script.includes("'del'")) locks.delete(k);
        return 1;
      },
    }),
  },
}));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../middleware/require-auth.js", () => ({ requireAgentRun: (_q: Request, _s: Response, n: NextFunction) => n() }));
vi.mock("../db.js", () => ({ prisma: {} }));

const { isSafeConversationId, sessionLocksRouter } = await import("./session-locks.js");
const { enterAs } = await import("../acl/principal.js");

const run: Principal = { kind: "run", userId: "user-a", ids: ["user-a"], orgId: "org-1", sessionId: "s-1", agentSlug: "helper" };
const service: Principal = { kind: "service", name: "xyne-claw" };

async function call(p: Principal, method: string, path: string, body?: unknown) {
  const app = express()
    .use(express.json())
    .use((req, _res, next) => {
      if (p.kind === "run") req.session = { userId: p.userId, sessionId: p.sessionId, sessionConversationId: "conv-one-0001" };
      enterAs(req, p, next);
    })
    .use(sessionLocksRouter);
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  } finally {
    server.close();
  }
}

const OWN = "/lock/conv-one-0001_helper";
const OTHER = "/lock/conv-two-0002_helper";
const held = { holder: "pod-1", ttlMs: 90_000 };

beforeEach(() => {
  locks.clear();
  evals.length = 0;
});

describe("session locks", () => {
  it("lets a run take, extend and free its own session's lock", async () => {
    expect((await call(run, "POST", OWN, held)).json).toMatchObject({ acquired: true });
    expect((await call(run, "POST", OWN, { ...held, holder: "pod-2" })).json).toMatchObject({ acquired: false });
    expect((await call(run, "POST", `${OWN}/refresh`, held)).json).toMatchObject({ refreshed: true });
    expect((await call(run, "DELETE", OWN, held)).json).toMatchObject({ released: true });
    expect(locks.size).toBe(0);
  });

  it("lets only the holder extend or free a lock, for at most 30 minutes", async () => {
    await call(run, "POST", OWN, held);
    const other = { ...held, holder: "pod-2" };
    expect((await call(run, "POST", `${OWN}/refresh`, other)).json).toMatchObject({ refreshed: false });
    expect((await call(run, "DELETE", OWN, other)).json).toMatchObject({ released: false });
    expect(locks.size).toBe(1);
    evals.length = 0;
    await call(run, "POST", `${OWN}/refresh`, { ...held, ttlMs: 1e12 });
    expect(evals).toEqual([["pod-1", String(30 * 60_000)]]);
  });

  it("refuses a holder that isn't text: a list would pass Redis a TTL of its own", async () => {
    for (const [method, suffix] of [["POST", ""], ["POST", "/refresh"], ["DELETE", ""]] as const) {
      expect((await call(run, method, OWN + suffix, { ...held, holder: ["pod-1", "99999999999"] })).status).toBe(400);
    }
    expect(evals).toEqual([]);
  });

  it("refuses another session's lock, and the runtime without a run", async () => {
    locks.set("claw-session-lock:conv-two-0002_helper", "pod-1");
    for (const [method, suffix] of [["POST", ""], ["POST", "/refresh"], ["DELETE", ""]] as const) {
      expect((await call(run, method, OTHER + suffix, held)).status).toBe(404);
      expect((await call(service, method, OWN + suffix, held)).status).toBe(403);
    }
    expect([...locks]).toEqual([["claw-session-lock:conv-two-0002_helper", "pod-1"]]);
  });

  it("no longer takes or hands out session files, or says whether a session is locked", async () => {
    expect((await call(service, "GET", OWN)).status).toBe(404);
    expect((await call(service, "POST", "/archive", { conversationId: "conv-one-0001", files: [] })).status).toBe(404);
    expect((await call(service, "GET", "/restore/conv-one-0001")).status).toBe(404);
  });

  it("accepts store keys through the runtime's 128-character limit", () => {
    expect(isSafeConversationId("x".repeat(128))).toBe(true);
    expect(isSafeConversationId("x".repeat(129))).toBe(false);
    expect(isSafeConversationId("unsafe/path")).toBe(false);
  });
});
