import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { BANK_ID, bankIdForAgent, bankIdForAgentOrg, DIGITAL_TWIN_BANK_ID } from "./types.js";

describe("bankIdForAgentOrg", () => {
  it("names the org by a hash of its whole id", () => {
    const org = createHash("sha256").update("cmxorg1", "utf8").digest("hex").slice(0, 12);
    expect(bankIdForAgentOrg("Helper Bot", "cmxorg1")).toBe(`xyne-${org}-helper-bot`);
  });

  it("gives orgs that share an id prefix different banks", () => {
    // cuid ids made in the same few ms share their first 8+ chars.
    const a = bankIdForAgentOrg("assistant", "cmxunhus0000aaaa");
    const b = bankIdForAgentOrg("assistant", "cmxunhus0000bbbb");
    expect(a).not.toBe(b);
  });

  it("is stable and never lands on the twin bank", () => {
    expect(bankIdForAgentOrg("helper", "org-1")).toBe(bankIdForAgentOrg("helper", "org-1"));
    expect(bankIdForAgentOrg("digital-twin", "org-1")).not.toBe(DIGITAL_TWIN_BANK_ID);
  });

  it("every bank id made has the form a bank id must have", () => {
    for (const slug of ["helper", "Helper Bot", "digital-twin", "agent-index", "tool-index", "a".repeat(80)]) {
      expect(bankIdForAgent(slug)).toMatch(BANK_ID);
      expect(bankIdForAgentOrg(slug, "org-1")).toMatch(BANK_ID);
    }
  });
});
