import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { guard } from "./guard.js";
import { runAs, type Principal } from "./principal.js";

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

const alice: Principal = { kind: "user", userId: "alice", ids: ["alice"], orgId: "org-a" };

function call(spec: Parameters<typeof guard>[0], p: Principal | undefined, req: Partial<Request>) {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
  const next = vi.fn();
  const run = () => guard(spec)({ params: {}, query: {}, body: {}, ...req } as Request, res as unknown as Response, next);
  return { res, next, done: p ? runAs(p, run) : run() };
}

describe("guard()", () => {
  it("lets through the principals it names, refuses others with 403", async () => {
    const ok = call({ who: ["user"] }, alice, {});
    await ok.done;
    expect(ok.next).toHaveBeenCalledWith();
    for (const p of [undefined, { kind: "service", name: "xyne-claw" } as Principal]) {
      const no = call({ who: ["user"] }, p, {});
      await no.done;
      expect(no.next).not.toHaveBeenCalled();
      expect(no.res.status).toHaveBeenCalledWith(403);
    }
  });

  it("answers 404 when a policy refuses an id, as for one that doesn't exist", async () => {
    const policy = vi.fn(async (_p: Principal, id: string) => id === "mine");
    const mine = call({ who: ["user"], params: { slug: policy } }, alice, { params: { slug: "mine" } });
    await mine.done;
    expect(mine.next).toHaveBeenCalledWith();
    const theirs = call({ who: ["user"], params: { slug: policy } }, alice, { params: { slug: "theirs" } });
    await theirs.done;
    expect(theirs.res.status).toHaveBeenCalledWith(404);
  });

  it("checks a body id when present, requires it when listed, and refuses a non-string", async () => {
    const policy = vi.fn(() => true);
    const absent = call({ who: ["user"], body: { conversationId: policy } }, alice, {});
    await absent.done;
    expect(absent.next).toHaveBeenCalledWith();
    expect(policy).not.toHaveBeenCalled();
    const missing = call({ who: ["user"], body: { conversationId: policy }, required: ["conversationId"] }, alice, {});
    await missing.done;
    expect(missing.res.status).toHaveBeenCalledWith(400);
    const array = call({ who: ["user"], body: { conversationId: policy } }, alice, { body: { conversationId: ["a"] } });
    await array.done;
    expect(array.res.status).toHaveBeenCalledWith(400);
  });

  it("runs the route-wide check last", async () => {
    const r = call({ who: ["user"], check: () => false }, alice, {});
    await r.done;
    expect(r.res.status).toHaveBeenCalledWith(404);
  });
});
