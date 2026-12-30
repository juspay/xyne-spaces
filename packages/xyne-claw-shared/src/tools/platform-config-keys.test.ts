import { describe, expect, it } from "vitest";
import { PLATFORM_ONLY_CONFIG_KEYS, stripPlatformConfigKeys } from "./platform-config-keys.js";
import { getAllCustomTools } from "./registry.js";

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

describe("tool settings", () => {
  // The keys tools declare that an agent's own config may set. A new one goes here or in PLATFORM_ONLY_CONFIG_KEYS.
  const SETTABLE = ["PARALLEL_API_KEY", "IMAGE_GENERATION_MODEL", "GOOGLE_ACCESS_TOKEN", "MICROSOFT_ACCESS_TOKEN"];

  it("are each a platform setting or one an agent may set", () => {
    const keys = new Set(getAllCustomTools().flatMap((tool) => Object.keys(tool.configSchema ?? {})));
    expect([...keys].filter((key) => !PLATFORM_ONLY_CONFIG_KEYS.has(key) && !SETTABLE.includes(key))).toEqual([]);
    expect(stripPlatformConfigKeys({ PARALLEL_API_KEY: "own", GCS_BUCKET_NAME: "b" })).toEqual({ PARALLEL_API_KEY: "own" });
  });
});
