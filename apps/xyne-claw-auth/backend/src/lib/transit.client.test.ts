import { describe, expect, it } from "vitest";
import type { Request } from "express";
import { runClientFromRequest } from "./transit.js";

const req = (ip: string | undefined, userAgent?: string) => ({ ip, headers: userAgent ? { "user-agent": userAgent } : {} }) as unknown as Request;

describe("runClientFromRequest", () => {
  it("takes the request's address and user agent", () => {
    expect(runClientFromRequest(req("203.0.113.7", "Chrome on macOS"))).toEqual({ ip: "203.0.113.7", userAgent: "Chrome on macOS" });
    expect(runClientFromRequest(req("2001:db8::1"))).toEqual({ ip: "2001:db8::1" });
  });

  it("cuts a long user agent and gives nothing without an address", () => {
    expect(runClientFromRequest(req("203.0.113.7", "x".repeat(600)))?.userAgent).toHaveLength(512);
    expect(runClientFromRequest(req(undefined, "Chrome"))).toBeUndefined();
    expect(runClientFromRequest(req("not-an-ip"))).toBeUndefined();
  });
});
