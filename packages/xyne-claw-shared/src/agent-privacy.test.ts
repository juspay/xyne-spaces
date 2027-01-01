import { describe, it, expect } from "vitest";
import {
  parseAgentPrivacy,
  isAgentInvocableBy,
  normalizeAgentPrivacy,
} from "./agent-privacy.js";

describe("parseAgentPrivacy", () => {
  it("defaults to everyone for absent/empty config", () => {
    for (const c of [undefined, null, {}, { privacy: null }, { privacy: {} }]) {
      expect(parseAgentPrivacy(c as Record<string, unknown>)).toEqual({ mode: "everyone", whitelist: [] });
    }
  });

  it("reads a well-formed whitelist and drops non-string ids", () => {
    expect(parseAgentPrivacy({ privacy: { mode: "whitelist", whitelist: ["u1", "u2", 3, "", null] } as unknown })).toEqual({
      mode: "whitelist",
      whitelist: ["u1", "u2"],
    });
  });

  it("treats mode:whitelist with no list as an empty whitelist (locked), not everyone", () => {
    expect(parseAgentPrivacy({ privacy: { mode: "whitelist" } as unknown })).toEqual({ mode: "whitelist", whitelist: [] });
  });
});

describe("isAgentInvocableBy", () => {
  it("allows anyone when mode is everyone (incl. anonymous)", () => {
    expect(isAgentInvocableBy({}, "u1")).toBe(true);
    expect(isAgentInvocableBy({}, undefined)).toBe(true);
    expect(isAgentInvocableBy({ privacy: { mode: "everyone" } as unknown }, "u1")).toBe(true);
  });

  it("allows only listed users under whitelist", () => {
    const cfg = { privacy: { mode: "whitelist", whitelist: ["alice", "bob", "carol"] } as unknown };
    expect(isAgentInvocableBy(cfg, "alice")).toBe(true);
    expect(isAgentInvocableBy(cfg, "carol")).toBe(true);
    expect(isAgentInvocableBy(cfg, "dave")).toBe(false);
  });

  it("does NOT implicitly allow an owner/admin who isn't listed (strict list)", () => {
    // The owner must add themselves; the whitelist is the exact allowed set.
    const cfg = { privacy: { mode: "whitelist", whitelist: ["alice"] } as unknown };
    expect(isAgentInvocableBy(cfg, "the-owner-not-in-list")).toBe(false);
  });

  it("denies everyone (incl. anonymous) when the whitelist is empty", () => {
    const cfg = { privacy: { mode: "whitelist", whitelist: [] } as unknown };
    expect(isAgentInvocableBy(cfg, "alice")).toBe(false);
    expect(isAgentInvocableBy(cfg, undefined)).toBe(false);
  });

  it("denies a null/empty caller under whitelist", () => {
    const cfg = { privacy: { mode: "whitelist", whitelist: ["alice"] } as unknown };
    expect(isAgentInvocableBy(cfg, "")).toBe(false);
    expect(isAgentInvocableBy(cfg, null)).toBe(false);
  });

  it("allows nobody when the privacy block says neither mode", () => {
    for (const privacy of ["whitelist", ["alice"], { mode: "wat" }, { whitelist: ["alice"] }]) {
      expect(isAgentInvocableBy({ privacy }, "alice")).toBe(false);
    }
  });
});

describe("normalizeAgentPrivacy", () => {
  it("canonicalizes everyone and clears the list", () => {
    expect(normalizeAgentPrivacy({ mode: "everyone", whitelist: ["x"] })).toEqual({ mode: "everyone", whitelist: [] });
  });

  it("dedupes and cleans a whitelist", () => {
    expect(normalizeAgentPrivacy({ mode: "whitelist", whitelist: ["a", "a", "b", "", 5] })).toEqual({
      mode: "whitelist",
      whitelist: ["a", "b"],
    });
  });

  it("preserves an intentionally-empty whitelist (locked agent)", () => {
    expect(normalizeAgentPrivacy({ mode: "whitelist", whitelist: [] })).toEqual({ mode: "whitelist", whitelist: [] });
  });

  it("clears an absent or empty block", () => {
    expect(normalizeAgentPrivacy(null)).toBeUndefined();
    expect(normalizeAgentPrivacy({})).toBeUndefined();
  });

  it("lets nobody in on a block it can't read, so saving another setting keeps it so", () => {
    for (const block of ["whitelist", ["alice"], { mode: "nope" }, { whitelist: ["alice"] }]) {
      expect(normalizeAgentPrivacy(block)).toEqual({ mode: "whitelist", whitelist: [] });
    }
  });

  it("round-trips through parse+isInvocable", () => {
    const p = normalizeAgentPrivacy({ mode: "whitelist", whitelist: ["u1"] });
    expect(isAgentInvocableBy({ privacy: p as unknown }, "u1")).toBe(true);
    expect(isAgentInvocableBy({ privacy: p as unknown }, "u2")).toBe(false);
  });
});
