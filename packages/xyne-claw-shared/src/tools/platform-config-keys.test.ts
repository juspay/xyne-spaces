import { describe, expect, it } from "vitest";
import { PLATFORM_ONLY_CONFIG_KEYS, stripPlatformConfigKeys } from "./platform-config-keys.js";

describe("KATA_TEMPLATE is a platform setting", () => {
  it("is dropped from anything an agent's own config or a run request supplies", () => {
    expect(PLATFORM_ONLY_CONFIG_KEYS.has("KATA_TEMPLATE")).toBe(true);
    // the template of another profile, put in an agent's config so a sandbox with no profile starts on that disk
    expect(stripPlatformConfigKeys({ KATA_TEMPLATE: "lotus-workspace-template", sandboxRepo: "mine", SOME_TOOL_SETTING: "x" })).toEqual({
      sandboxRepo: "mine",
      SOME_TOOL_SETTING: "x",
    });
  });
});
