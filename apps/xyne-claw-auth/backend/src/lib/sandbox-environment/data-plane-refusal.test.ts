import { describe, expect, it } from "vitest";
import { DataPlaneError } from "../data-plane.js";
import { dataPlaneRefusal, onDataPlane, refusalCode } from "./data-plane-refusal.js";

const said = (status: number, reason?: string) => dataPlaneRefusal("approval", new DataPlaneError(status, "data plane", reason));

describe("a refusal of the data plane, in words", () => {
  it("says what a known code means, and gives the code of any other", () => {
    expect(said(403, "not-an-approver")).toMatchObject({ status: 403, code: "not-an-approver", message: expect.stringMatching(/^approval: you are not on the platform's list .*\(not-an-approver\); nothing changed$/) });
    expect(said(409, "some-new-code: TEST ONLY detail")).toMatchObject({ status: 409, code: "some-new-code", message: "approval: the data plane refused (some-new-code); nothing changed" });
    // never more of its answer, and no name of an object's own member for a code
    expect(said(400, "TEST ONLY free text")).toMatchObject({ code: "refused", message: "approval: the data plane refused (refused); nothing changed" });
    expect(said(400, "constructor")).toMatchObject({ code: "constructor", message: "approval: the data plane refused (constructor); nothing changed" });
    expect(refusalCode(new DataPlaneError(403, "x", `${"a".repeat(65)}`))).toBe("refused");
  });

  it("takes the missing list of approvers for a refusal; any other 5xx, and that code with another status, for a failure", async () => {
    expect(said(503, "approvers-not-set")).toMatchObject({ status: 503, code: "approvers-not-set", message: expect.stringContaining("Whoever runs Claw must set it") });
    for (const [status, reason] of [[503, "overloaded"], [503, undefined], [500, "approvers-not-set"], [502, "not-an-approver"]] as const) {
      expect(said(status, reason), `${status} ${reason}`).toBeNull();
      await expect(onDataPlane("approval", () => Promise.reject(new DataPlaneError(status, "data plane", reason)))).rejects.toMatchObject({ status: 502, code: undefined });
    }
    expect(dataPlaneRefusal("approval", new Error("connect ECONNREFUSED"))).toBeNull();
    await expect(onDataPlane("approval", () => Promise.reject(new DataPlaneError(503, "data plane", "approvers-not-set")))).rejects.toMatchObject({ status: 503, code: "approvers-not-set" });
    expect(await onDataPlane("approval", async () => 1)).toBe(1);
  });
});
