import { describe, expect, it } from "vitest";
import { ToolResultError } from "xyne-claw-shared/mcp/shape";
import { DataPlaneError } from "./data-plane.js";
import { NoConnectionError } from "./mcp-connection-relay.js";
import { toolErrorForLog } from "./tool-error-log.js";

describe("toolErrorForLog", () => {
  it("gives a tool's failed reply as kind, code and status, without its words", () => {
    const err = new ToolResultError('Edit canvas error: Spaces API 403: {"error":"Quarterly plan is locked"}', 403);
    expect(toolErrorForLog(err)).toBe("ToolResultError code=PERMISSION_DENIED status=403");
  });

  it("reads the status from the message when nothing else carries it", () => {
    expect(toolErrorForLog(new Error("Spaces API 404: Quarterly plan"))).toBe("Error code=NOT_FOUND status=404");
  });

  it("keeps the data plane's reason", () => {
    expect(toolErrorForLog(new DataPlaneError(403, "data plane /v1/mcp/execute 403: device-unknown", "device-unknown")))
      .toBe("DataPlaneError code=PERMISSION_DENIED status=403 reason=device-unknown");
  });

  it("keeps the network code of a call that got no answer", () => {
    const err = new TypeError("fetch failed", { cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED" }) });
    expect(toolErrorForLog(err)).toBe("TypeError code=UPSTREAM_UNAVAILABLE cause=Error network=ECONNREFUSED");
    const wrapped = new DataPlaneError(503, "data plane unreachable: fetch failed", undefined, { cause: err });
    expect(toolErrorForLog(wrapped)).toBe("DataPlaneError code=UPSTREAM_UNAVAILABLE status=503 cause=TypeError network=ECONNREFUSED");
  });

  it("keeps undici's codes, and no other word given as a code", () => {
    expect(toolErrorForLog(Object.assign(new Error("x"), { code: "UND_ERR_SOCKET" }))).toBe("Error code=INTERNAL network=UND_ERR_SOCKET");
    expect(toolErrorForLog(Object.assign(new Error("x"), { code: "Falcon" }))).toBe("Error code=INTERNAL");
  });

  it("gives a write with no connection its own code", () => {
    expect(toolErrorForLog(new NoConnectionError("No github connection for this user."))).toBe("NoConnectionError code=CONNECTION_REQUIRED");
  });

  it("reads the status of a refused bot send", () => {
    expect(toolErrorForLog(new Error("Spaces 403: Falcon is archived"))).toBe("Error code=INTERNAL status=403");
    expect(toolErrorForLog(new Error("Falcon said Spaces 403: no"))).toBe("Error code=INTERNAL");
  });

  it("takes words only from errors, and the reason only from the data plane's", () => {
    expect(toolErrorForLog({ name: "Falcon", reason: "Falcon", code: "Falcon", cause: { code: "Falcon" } })).toBe("object code=INTERNAL");
    expect(toolErrorForLog(Object.assign(new Error("x"), { reason: "Falcon" }))).toBe("Error code=INTERNAL");
    expect(toolErrorForLog(new DataPlaneError(409, "x", "Falcon is locked"))).toBe("DataPlaneError code=CONFLICT status=409");
    expect(toolErrorForLog("Falcon")).toBe("string code=INTERNAL");
  });

  it("never throws, whatever was thrown", () => {
    const unreadable = Object.defineProperty(new Error("x"), "status", { get: () => { throw new Error("no"); } });
    expect(toolErrorForLog(unreadable)).toBe("unreadable error");
    expect(toolErrorForLog(Object.create(null))).toBe("unreadable error");
    expect(toolErrorForLog(null)).toBe("object code=INTERNAL");
    expect(toolErrorForLog(undefined)).toBe("undefined code=INTERNAL");
  });
});
