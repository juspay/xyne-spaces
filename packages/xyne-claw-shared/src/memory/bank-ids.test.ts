import { describe, expect, it } from "vitest";
import {
  agentBankId,
  agentIndexBankId,
  isUserBankId,
  memoryBankIdForScope,
  TOOL_INDEX_BANK_ID,
  userBankId,
} from "./types.js";

describe("bank ids", () => {
  it("builds agent, user and agent-index ids from immutable ids", () => {
    expect(agentBankId("org1", "cagent123")).toBe("org:org1:agent:cagent123");
    expect(userBankId("org1", "user-9")).toBe("org:org1:user:user-9");
    expect(agentIndexBankId("org1")).toBe("org:org1:index:agents");
    expect(TOOL_INDEX_BANK_ID).toBe("platform:tools");
  });

  it("keeps ids verbatim (no slug sanitizing)", () => {
    expect(agentBankId("OrgA", "Agent_ID.1")).toBe("org:OrgA:agent:Agent_ID.1");
  });

  it.each([
    ["empty", ""],
    ["blank", "   "],
    ["padded", " org1"],
    ["colon", "org:1"],
    ["slash", "org/1"],
  ])("rejects an org id that is %s", (_label, orgId) => {
    expect(() => agentBankId(orgId, "a1")).toThrow(/orgId/);
    expect(() => userBankId(orgId, "u1")).toThrow(/orgId/);
    expect(() => agentIndexBankId(orgId)).toThrow(/orgId/);
  });

  it.each([
    ["empty", ""],
    ["colon", "a:1"],
    ["slash", "a/1"],
  ])("rejects an agent or user id that is %s", (_label, id) => {
    expect(() => agentBankId("org1", id)).toThrow(/agentId/);
    expect(() => userBankId("org1", id)).toThrow(/userId/);
  });

  it("rejects non-string ids", () => {
    expect(() => agentBankId("org1", undefined as unknown as string)).toThrow(/agentId/);
  });

  it("recognises personal banks", () => {
    expect(isUserBankId("org:org1:user:u1")).toBe(true);
    expect(isUserBankId("org:org1:agent:a1")).toBe(false);
    expect(isUserBankId("org:org1:index:agents")).toBe(false);
    expect(isUserBankId("platform:tools")).toBe(false);
  });
});

describe("memoryBankIdForScope", () => {
  const scope = { orgId: "o1", agentId: "a1", userOrgId: "o2" };

  it("gives a shared agent its own bank", () => {
    expect(memoryBankIdForScope(scope, "helper", "u1")).toBe("org:o1:agent:a1");
  });

  it("gives the twin the run user's bank in the user's org", () => {
    expect(memoryBankIdForScope(scope, "digital-twin", "u1")).toBe("org:o2:user:u1");
    expect(memoryBankIdForScope(scope, "Digital_Twin", "u1")).toBe("org:o2:user:u1");
  });

  it("refuses the twin without the user's org", () => {
    expect(() => memoryBankIdForScope({ orgId: "o1", agentId: "a1" }, "digital-twin", "u1")).toThrow(/user's org/);
  });
});
