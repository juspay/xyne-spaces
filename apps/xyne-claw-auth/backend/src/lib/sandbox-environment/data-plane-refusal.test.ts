import { describe, expect, it } from "vitest";
import { DataPlaneError } from "../data-plane.js";
import { dataPlaneRefusal, onDataPlane, refusalCode } from "./data-plane-refusal.js";

const said = (status: number, reason?: string) => dataPlaneRefusal("approval", new DataPlaneError(status, "data plane", reason));

describe("a refusal of the data plane, in words", () => {
  it("says what a known code means, and gives the code of any other", () => {
    expect(said(403, "not-an-org-admin")).toMatchObject({ status: 403, code: "not-an-org-admin", message: "approval: only an admin of your organization may do this (not-an-org-admin); nothing changed" });
    expect(said(409, "some-new-code: TEST ONLY detail")).toMatchObject({ status: 409, code: "some-new-code", message: "approval: the data plane refused (some-new-code); nothing changed" });
    // never more of its answer, and no name of an object's own member for a code
    expect(said(400, "TEST ONLY free text")).toMatchObject({ code: "refused", message: "approval: the data plane refused (refused); nothing changed" });
    expect(said(400, "constructor")).toMatchObject({ code: "constructor", message: "approval: the data plane refused (constructor); nothing changed" });
    expect(refusalCode(new DataPlaneError(403, "x", `${"a".repeat(65)}`))).toBe("refused");
  });

  it("takes any 5xx for a failure, whatever code it names", async () => {
    for (const [status, reason] of [[503, "overloaded"], [503, undefined], [500, "not-found"], [502, "not-an-org-admin"]] as const) {
      expect(said(status, reason), `${status} ${reason}`).toBeNull();
      await expect(onDataPlane("approval", () => Promise.reject(new DataPlaneError(status, "data plane", reason)))).rejects.toMatchObject({ status: 502, code: undefined });
    }
    expect(dataPlaneRefusal("approval", new Error("connect ECONNREFUSED"))).toBeNull();
    expect(await onDataPlane("approval", async () => 1)).toBe(1);
  });
});
