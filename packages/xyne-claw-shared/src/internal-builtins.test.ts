import { describe, expect, it } from "vitest";
import { internalBuiltinsEnabled } from "./internal-builtins.js";
import { REPO_CONFIGS } from "./tools/sandbox/repo-configs.js";
import { selectBuiltinRepoConfigs } from "./tools/sandbox/repo-config-source.js";
import {
  INTERNAL_SUBAGENT_NAMES,
  selectSubagentDefinitions,
} from "./tools/subagents/definitions.js";

describe("internalBuiltinsEnabled", () => {
  it("is on unless XYNE_INTERNAL_BUILTINS is false", () => {
    expect(internalBuiltinsEnabled({})).toBe(true);
    expect(internalBuiltinsEnabled({ XYNE_INTERNAL_BUILTINS: "true" })).toBe(
      true,
    );
    expect(internalBuiltinsEnabled({ XYNE_INTERNAL_BUILTINS: "" })).toBe(true);
    expect(internalBuiltinsEnabled({ XYNE_INTERNAL_BUILTINS: "false" })).toBe(
      false,
    );
    expect(internalBuiltinsEnabled({ XYNE_INTERNAL_BUILTINS: " FALSE " })).toBe(
      false,
    );
  });
});

describe("built-in sandbox profiles", () => {
  it("are all kept by default and none on a client stack", () => {
    expect(selectBuiltinRepoConfigs(true)).toBe(REPO_CONFIGS);
    expect(selectBuiltinRepoConfigs(false)).toEqual({});
  });
});

describe("built-in subagents", () => {
  it("drop only the internal-tool subagents on a client stack", () => {
    const all = selectSubagentDefinitions(true).map((d) => d.name);
    const client = selectSubagentDefinitions(false).map((d) => d.name);
    for (const name of INTERNAL_SUBAGENT_NAMES) {
      expect(all).toContain(name);
      expect(client).not.toContain(name);
    }
    expect(client).toEqual(
      all.filter((name) => !INTERNAL_SUBAGENT_NAMES.has(name)),
    );
  });

  it("no longer name Juspay in any client-stack subagent", () => {
    const text = JSON.stringify(selectSubagentDefinitions(false));
    expect(text).not.toMatch(/juspay/i);
  });
});
