import { describe, expect, it } from "vitest";
import { currentPrincipal, runAs, type Principal } from "./principal.js";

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
