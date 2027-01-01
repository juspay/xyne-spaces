/** A run stores and reads pending questions for its own person only (user A's run vs B's and C's). */
import type { NextFunction, Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "../acl/principal.js";

const store = vi.hoisted(() => new Map<string, string>());
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      get: async (k: string) => store.get(k) ?? null,
      set: async (k: string, v: string, ...opts: unknown[]) => {
        if (opts.includes("NX") && store.has(k)) return null;
        store.set(k, v);
        return "OK";
      },
    }),
  },
}));
vi.mock("../config.js", async () => ({ CONFIG: { sessionSigningKey: (await import("node:crypto")).randomBytes(32) } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../lib/service-assertion.js", () => ({ requireRuntime: (_q: Request, _s: Response, n: NextFunction) => n() }));
vi.mock("../middleware/require-auth.js", () => ({ requireAgentRun: (_q: Request, _s: Response, n: NextFunction) => n() }));
vi.mock("../db.js", () => ({ prisma: {} }));

const { pendingQuestionsRouter } = await import("./pending-questions.js");
const { runAs } = await import("../acl/principal.js");
const { readNote, signNote } = await import("../lib/session-note.js");
const KEY = "sealed:pending-question:q-a";

type Handle = (req: Request, res: Response, next: NextFunction) => unknown;
const run = (userId: string, orgId: string): Principal => ({ kind: "run", userId, ids: [userId], orgId, sessionId: `s-${userId}`, agentSlug: "bot" });

/** One route's whole stack as `p` (the auth gates are passed through: the principal is theirs). */
function call(method: string, path: string, p: Principal, req: { params?: object; body?: object }) {
  const layer = (pendingQuestionsRouter as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Handle }> } }> }).stack.find(
    (l) => l.route?.path === path && l.route.methods[method],
  )!;
  const handles = layer.route!.stack.map((l) => l.handle);
  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    let status = 200;
    const res = {
      status: (c: number) => ((status = c), res),
      setHeader: () => res,
      json: (body: unknown) => (resolve({ status, body }), res),
    } as unknown as Response;
    const r = { method: method.toUpperCase(), headers: {}, query: {}, params: {}, body: {}, ...req } as unknown as Request;
    const step = (i: number) => (err?: unknown) => {
      if (err) return reject(err);
      Promise.resolve(handles[i]!(r, res, step(i + 1))).catch(reject);
    };
    runAs(p, () => step(0)());
  });
}

const question = { questionId: "q-a", questions: [{ id: "q1", question: "?", type: "open_ended" }] };

beforeEach(() => store.clear());

describe("pending questions", () => {
  it("stores a question for the run's own person, and only they read it back", async () => {
    expect((await call("post", "/", run("user-a", "org-1"), { body: question })).status).toBe(200);
    expect(readNote(KEY, store.get(KEY))).toMatchObject({ userId: "user-a" });
    expect((await call("get", "/:id", run("user-a", "org-1"), { params: { id: "q-a" } })).status).toBe(200);
    for (const other of [run("user-b", "org-1"), run("user-c", "org-2")]) {
      expect((await call("get", "/:id", other, { params: { id: "q-a" } })).status).toBe(404);
    }
  });

  it("refuses a question set that is too long to keep", async () => {
    const long = { ...question, questions: [{ id: "q1", question: "?".repeat(70_000), type: "open_ended" }] };
    await expect(call("post", "/", run("user-a", "org-1"), { body: long })).rejects.toMatchObject({ status: 400 });
    expect(store.size).toBe(0);
  });

  it("refuses a run storing a question under another person", async () => {
    expect((await call("post", "/", run("user-b", "org-1"), { body: { ...question, userId: "user-a" } })).status).toBe(404);
    expect(store.size).toBe(0);
  });

  it("refuses a run replacing another person's question, but not its own person's", async () => {
    await call("post", "/", run("user-a", "org-1"), { body: question });
    const before = store.get(KEY);
    expect(before).toBeTruthy();
    const replaced = await call("post", "/", run("user-b", "org-1"), { body: question }).catch((e: { status?: number }) => ({ status: e.status }));
    expect(replaced.status).toBe(404);
    expect(store.get(KEY)).toBe(before);
    expect((await call("post", "/", run("user-a", "org-1"), { body: { ...question, channelId: "c-2" } })).status).toBe(200);
    expect(readNote(KEY, store.get(KEY))).toMatchObject({ userId: "user-a", channelId: "c-2" });
  });

  it("refuses a caller that is not a run", async () => {
    const service: Principal = { kind: "service", name: "xyne-claw" };
    expect((await call("post", "/", service, { body: question })).status).toBe(403);
    expect(store.size).toBe(0);
  });

  it("answers with a question kept for its own id only", async () => {
    const stored = { ...question, userId: "user-a", agentSlug: "bot", channelId: "", conversationId: "", sessionId: "s-user-a" };
    for (const raw of [JSON.stringify(stored), signNote("sealed:pending-question:q-b", stored)]) {
      store.set(KEY, raw);
      expect((await call("get", "/:id", run("user-a", "org-1"), { params: { id: "q-a" } }).catch((err: { status?: number }) => ({ status: err.status }))).status).toBe(404);
    }
  });
});
