import { describe, expect, it } from "vitest";
import { currentPrincipal, isPersonInOrg, memoized, runAs, type Principal } from "./principal.js";

const scheduler: Principal = { kind: "service", name: "scheduler" };

/** Like a Prisma query: does its work only when awaited. */
function lazyQuery(): PromiseLike<Principal | undefined> {
  return { then: (resolve, reject) => Promise.resolve(currentPrincipal()).then(resolve, reject) };
}

describe("runAs", () => {
  it("runs a lazy query returned from fn as the principal, though it executes on await", async () => {
    expect(await runAs(scheduler, () => lazyQuery())).toEqual(scheduler);
    expect(await runAs(scheduler, async () => lazyQuery())).toEqual(scheduler);
    expect(currentPrincipal()).toBeUndefined();
  });

  it("returns a plain value as it is", () => {
    expect(runAs(scheduler, () => currentPrincipal())).toEqual(scheduler);
  });
});

describe("memoized", () => {
  it("works an answer out once per request or job, and again in another", async () => {
    let calls = 0;
    const ask = () => memoized("agentAdmin:u:o", async () => ++calls);
    expect(await runAs(scheduler, async () => [await ask(), await ask()])).toEqual([1, 1]);
    expect(await runAs(scheduler, ask)).toBe(2);
    // Outside any request or job: each time.
    await ask();
    await ask();
    expect(calls).toBe(4);
  });
});

describe("isPersonInOrg", () => {
  it("is a person or a run of one, acting in an org", () => {
    expect(isPersonInOrg({ kind: "user", userId: "u", ids: ["u"], orgId: "o" })).toBe(true);
    expect(isPersonInOrg({ kind: "user", userId: "u", ids: ["u"], orgId: undefined })).toBe(false);
    expect(isPersonInOrg(scheduler)).toBe(false);
    expect(isPersonInOrg(undefined)).toBe(false);
  });
});
