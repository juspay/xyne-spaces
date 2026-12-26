import { describe, expect, it } from "vitest";
import { ToolResultError } from "xyne-claw-shared/mcp/shape";
import { DataPlaneError } from "./data-plane.js";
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
    expect(toolErrorForLog(err)).toBe("TypeError code=UPSTREAM_UNAVAILABLE network=ECONNREFUSED");
  });

  it("leaves out a reason that is a sentence", () => {
    expect(toolErrorForLog({ reason: "Quarterly plan is locked" })).toBe("object code=INTERNAL");
    expect(toolErrorForLog("Quarterly plan is locked")).toBe("string code=INTERNAL");
  });
});
