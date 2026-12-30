import { describe, it, expect } from "vitest";
import { errorName } from "../src/error-name.js";

describe("errorName", () => {
  it("gives the kind and code of an error, never its message", () => {
    const failed = new TypeError("the reply text", { cause: Object.assign(new Error("more text"), { code: "ECONNREFUSED" }) });
    expect(errorName(failed)).toContain("ECONNREFUSED");
    for (const err of [failed, new SyntaxError("the reply text"), "the reply text"]) expect(errorName(err)).not.toContain("text");
  });
});
