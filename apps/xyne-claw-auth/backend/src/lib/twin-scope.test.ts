import { describe, expect, it } from "vitest";
import { draftOwnerScope } from "./twin-scope.js";

describe("draftOwnerScope", () => {
  it("names the owner for a twin's draft only", () => {
    const run = { agentSlug: "digital-twin", mentionedUserId: "u1" };
    expect(draftOwnerScope({ ...run, responseMode: "approval" })).toBe("u1");
    // Mentioned or messaged itself: it took the thread's own slot, and must release that one.
    expect(draftOwnerScope({ ...run, responseMode: "conversation" })).toBeUndefined();
    expect(draftOwnerScope({ ...run, agentSlug: "helper", responseMode: "approval" })).toBeUndefined();
  });
});
