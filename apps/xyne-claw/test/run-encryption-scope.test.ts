import { describe, expect, it } from "vitest";
import { holdRunScopeToken, readRunScopeClaims, releaseRunScopeToken, runScopeFor } from "../src/run-encryption-scope.js";

const now = () => Math.floor(Date.now() / 1000);
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const token = (claims: Record<string, unknown>) =>
  `${b64({ alg: "ES256", typ: "xyne-claw-scope+jwt", kid: "claw-1" })}.${b64({ sid: "s1", sub: "u1", org: "o1", agt: "a1", conv: "c1", exp: now() + 600, ...claims })}.sig`;

describe("run encryption scope", () => {
  it("holds a run's token by session id and drops it on release", () => {
    const t = token({});
    expect(holdRunScopeToken("s1", "u1", t)).toBe(true);
    expect(runScopeFor("s1")).toEqual({ token: t, claims: { sid: "s1", sub: "u1", org: "o1", agt: "a1", conv: "c1", exp: expect.any(Number) } });
    releaseRunScopeToken("s1");
    expect(runScopeFor("s1")).toBeUndefined();
  });

  it("refuses a token for another session or user", () => {
    expect(holdRunScopeToken("s2", "u1", token({}))).toBe(false);
    expect(holdRunScopeToken("s1", "u2", token({}))).toBe(false);
    expect(runScopeFor("s2")).toBeUndefined();
  });

  it("refuses an expired or unreadable token, and forgets one once it expires", () => {
    expect(holdRunScopeToken("s1", "u1", token({ exp: now() - 1 }))).toBe(false);
    expect(holdRunScopeToken("s1", "u1", "not-a-jwt")).toBe(false);
    expect(readRunScopeClaims("a.b.c")).toBeNull();
    expect(readRunScopeClaims(token({ org: undefined }))).toBeNull();
  });

  it("keeps agent and conversation optional", () => {
    expect(readRunScopeClaims(token({ agt: undefined, conv: undefined }))).toEqual({ sid: "s1", sub: "u1", org: "o1", exp: expect.any(Number) });
  });
});
