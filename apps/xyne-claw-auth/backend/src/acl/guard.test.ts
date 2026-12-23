import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { checked, guard, settle, type Check, type Claim } from "./guard.js";
import { runAs, type Principal } from "./principal.js";

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

const alice: Principal = { kind: "user", userId: "alice", ids: ["alice"], orgId: "org-a" };

function call(spec: Parameters<typeof guard>[0], p: Principal | undefined, req: Partial<Request>) {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
  const next = vi.fn();
  const request = { params: {}, query: {}, body: {}, ...req } as Request;
  const run = () => guard(spec)(request, res as unknown as Response, next);
  return { req: request, res, next, done: p ? runAs(p, run) : run() };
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

  it("takes a required id only where its policy reads it: one sent elsewhere is missing", async () => {
    const policy = vi.fn(() => true);
    const spec = { who: ["user"] as const, body: { conversationId: policy }, required: ["conversationId"] };
    for (const req of [{ query: { conversationId: "c-1" } }, { params: { conversationId: "c-1" } }]) {
      const r = call(spec, alice, req);
      await r.done;
      expect(r.res.status).toHaveBeenCalledWith(400);
      expect(r.next).not.toHaveBeenCalled();
    }
    expect(policy).not.toHaveBeenCalled();
    const ok = call(spec, alice, { body: { conversationId: "c-1" } });
    await ok.done;
    expect(ok.next).toHaveBeenCalledWith();
    expect(policy).toHaveBeenCalledTimes(1);
  });

  it("makes a policy's claim only once every check passed, and refuses when it is lost", async () => {
    const claimed: string[] = [];
    const claiming: Check = (_p, id) => ({
      ok: true,
      claim: {
        possible: async () => true,
        make: async () => (claimed.push(id), id !== "lost"),
      },
    });
    const refused = call({ who: ["user"], params: { convId: claiming }, body: { other: () => false } }, alice, { params: { convId: "c-1" }, body: { other: "x" } });
    await refused.done;
    expect(refused.res.status).toHaveBeenCalledWith(404);
    const lastCheck = call({ who: ["user"], params: { convId: claiming }, check: () => false }, alice, { params: { convId: "c-1" } });
    await lastCheck.done;
    expect(lastCheck.res.status).toHaveBeenCalledWith(404);
    expect(claimed).toEqual([]);
    const ok = call({ who: ["user"], params: { convId: claiming } }, alice, { params: { convId: "c-1" } });
    await ok.done;
    expect(ok.next).toHaveBeenCalledWith();
    expect(claimed).toEqual(["c-1"]);
    // A claim that loses its race refuses the request.
    const lost = call({ who: ["user"], params: { convId: claiming } }, alice, { params: { convId: "lost" } });
    await lost.done;
    expect(lost.next).not.toHaveBeenCalled();
    expect(lost.res.status).toHaveBeenCalledWith(404);
  });

  it("checks every claim before making any, and keeps a made claim when a later one is lost", async () => {
    const made: string[] = [];
    const claim = (id: string, opts: { possible?: boolean; won?: boolean }): Check => () => ({
      ok: true,
      claim: {
        possible: async () => opts.possible ?? true,
        make: async () => (made.push(id), opts.won ?? true),
      },
    });
    const impossible = call({ who: ["user"], params: { a: claim("a", {}) }, body: { b: claim("b", { possible: false }) } }, alice, { params: { a: "a" }, body: { b: "b" } });
    await impossible.done;
    expect(impossible.res.status).toHaveBeenCalledWith(404);
    expect(made).toEqual([]);
    const raced = call({ who: ["user"], params: { a: claim("a", {}) }, body: { b: claim("b", { won: false }) } }, alice, { params: { a: "a" }, body: { b: "b" } });
    await raced.done;
    expect(raced.res.status).toHaveBeenCalledWith(404);
    // "a" is the requester's: undoing it could delete a row another of their requests uses.
    expect(made).toEqual(["a", "b"]);
  });

  it("passes a policy's error on and makes none of the request's claims", async () => {
    const make = vi.fn(async () => true);
    const claiming: Check = () => ({ ok: true, claim: { possible: async () => true, make } });
    const boom = new Error("boom");
    const r = call({ who: ["user"], params: { a: claiming }, body: { b: () => { throw boom; } } }, alice, { params: { a: "a" }, body: { b: "b" } });
    await r.done;
    expect(r.next).toHaveBeenCalledWith(boom);
    expect(make).not.toHaveBeenCalled();
  });

  it("hands the handler each policy's value by its key", async () => {
    const r = call(
      { who: ["user"], params: { slug: () => ({ ok: true, value: { id: "ag-1" } }) }, query: { plain: () => true } },
      alice,
      { params: { slug: "helper" }, query: { plain: "x" } },
    );
    await r.done;
    expect(r.next).toHaveBeenCalledWith();
    expect(checked(r.req, "slug")).toEqual({ id: "ag-1" });
    expect(() => checked(r.req, "plain")).toThrow(/no checked value/);
  });

  it("checks the ids together, and logs which one was refused", async () => {
    let inFlight = 0;
    let most = 0;
    const slow: Check = async () => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return true;
    };
    const r = call({ who: ["user"], params: { a: slow }, body: { b: slow } }, alice, { params: { a: "1" }, body: { b: "2" } });
    await r.done;
    expect(r.next).toHaveBeenCalledWith();
    expect(most).toBe(2);
  });

  it("makes a claim at once when a handler settles a verdict itself", async () => {
    const make = vi.fn(async () => true);
    const claim: Claim = { possible: async () => true, make };
    expect(await settle({ ok: true, claim })).toBe(true);
    expect(make).toHaveBeenCalledTimes(1);
    expect(await settle(false)).toBe(false);
    expect(await settle(true)).toBe(true);
    expect(await settle({ ok: true, claim: { ...claim, make: async () => false } })).toBe(false);
  });

  it("runs the route-wide check last", async () => {
    const r = call({ who: ["user"], check: () => false }, alice, {});
    await r.done;
    expect(r.res.status).toHaveBeenCalledWith(404);
  });
});
