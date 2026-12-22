/** A run locks its own session only; any other caller or session is refused before Redis is touched. */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Request, type Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "../acl/principal.js";

const locks = vi.hoisted(() => new Map<string, string>());
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      get: async (k: string) => locks.get(k) ?? null,
      set: async (k: string, v: string) => (locks.has(k) ? null : (locks.set(k, v), "OK")),
      eval: async (script: string, _n: number, k: string, holder: string) => {
        if (locks.get(k) !== holder) return 0;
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

beforeEach(() => locks.clear());

describe("session locks", () => {
  it("lets a run take, extend and free its own session's lock", async () => {
    expect((await call(run, "POST", OWN, held)).json).toMatchObject({ acquired: true });
    expect((await call(run, "POST", OWN, { ...held, holder: "pod-2" })).json).toMatchObject({ acquired: false });
    expect((await call(run, "POST", `${OWN}/refresh`, held)).json).toMatchObject({ refreshed: true });
    expect((await call(run, "DELETE", OWN, held)).json).toMatchObject({ released: true });
    expect(locks.size).toBe(0);
  });

  it("refuses another session's lock, and the runtime without a run", async () => {
    locks.set("claw-session-lock:conv-two-0002_helper", "pod-1");
    for (const [method, suffix] of [["POST", ""], ["POST", "/refresh"], ["DELETE", ""]] as const) {
      expect((await call(run, method, OTHER + suffix, held)).status).toBe(404);
      expect((await call(service, method, OWN + suffix, held)).status).toBe(403);
    }
    expect([...locks]).toEqual([["claw-session-lock:conv-two-0002_helper", "pod-1"]]);
  });

  it("tells the runtime's tooling whether a session is locked", async () => {
    locks.set("claw-session-lock:conv-two-0002_helper", "pod-1");
    expect((await call(service, "GET", OTHER)).json).toMatchObject({ locked: true });
  });

  it("no longer takes or hands out session files", async () => {
    expect((await call(service, "POST", "/archive", { conversationId: "conv-one-0001", files: [] })).status).toBe(404);
    expect((await call(service, "GET", "/restore/conv-one-0001")).status).toBe(404);
  });

  it("accepts store keys through the runtime's 128-character limit", () => {
    expect(isSafeConversationId("x".repeat(128))).toBe(true);
    expect(isSafeConversationId("x".repeat(129))).toBe(false);
    expect(isSafeConversationId("unsafe/path")).toBe(false);
  });
});
