/**
 * tool-catalog-alias.test.ts — regression for the 2026-07-30 incident: prod's
 * active GitHub connector is registered as serverType "github-mcp-npx", which
 * had no SUBAGENT_DEFINITIONS entry, so buildToolCatalog dropped its whole
 * group and fast-mode agents saw ZERO GitHub tools (while normal mode passed
 * them through fine). Alias-aware lookup must route alias types into the fast
 * catalog under the canonical subagent source, and the write split must
 * behave identically for alias and canonical types.
 */
import { describe, it, expect } from "vitest";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { findSubagentDefinitionForServer } from "xyne-claw-shared";
import { buildToolCatalog, buildFastModeDirectTools } from "../src/tool-catalog.js";
import type { McpToolGroup } from "../src/mcp.js";

function tool(name: string, description = `${name} desc`): ToolDefinition {
  return { name, description, parameters: { type: "object", properties: {} } } as unknown as ToolDefinition;
}

const githubNpxGroup: McpToolGroup = {
  serverType: "github-mcp-npx",
  serverName: "GitHub",
  tools: [tool("GitHub__create_pull_request"), tool("GitHub__search_code"), tool("GitHub__merge_pull_request")],
  writeTools: ["merge_pull_request"],
};

describe("subagent definition alias lookup", () => {
  it("resolves github-mcp-npx to the github definition", () => {
    const def = findSubagentDefinitionForServer("github-mcp-npx");
    expect(def?.name).toBe("github");
    expect(findSubagentDefinitionForServer("github")?.name).toBe("github");
  });

  it("still returns undefined for genuinely unknown server types", () => {
    expect(findSubagentDefinitionForServer("no-such-server")).toBeUndefined();
  });
});

describe("fast-mode catalog with alias server type", () => {
  it("includes alias-group tools, writes included, under the canonical subagent source", () => {
    const items = buildToolCatalog({ groups: [githubNpxGroup], includeSubagentTools: true });
    const names = items.map((i) => i.entry.name);
    expect(names).toContain("GitHub__create_pull_request");
    expect(names).toContain("GitHub__search_code");
    // Writes are catalogued too, so they can go dormant like everything else.
    // They used to be excluded and pushed to the parent palette instead, which
    // made them permanently prompt-resident. Safety is the signed pendingAction
    // gate on execute, not residency in the prompt.
    expect(names).toContain("GitHub__merge_pull_request");
    for (const i of items) expect(i.entry.source).toBe("subagent:github");
  });

  it("splits alias-group write tools into always-active direct tools", () => {
    const { directTools } = buildFastModeDirectTools({ groups: [githubNpxGroup] });
    expect(directTools.map((t) => t.name)).toEqual(["GitHub__merge_pull_request"]);
  });

  it("keeps the tools picked one by one active, by whole name or server key", () => {
    const groups = [{ ...githubNpxGroup, writeTools: [], tools: [tool("GitHub__search"), tool("GitHub__research"), Object.assign(tool("GitHub__get_file"), { serverToolKey: "github-mcp-npx__get_file" })] }];
    const { directTools } = buildFastModeDirectTools({ groups, directPickSuffixes: ["search", "github-mcp-npx__get_file"] });
    expect(directTools.map((t) => t.name)).toEqual(["GitHub__search", "GitHub__get_file"]);
  });

  it("keeps our own wrapped tools picked one by one active, by whole name", () => {
    const customTools = ["Tester__page-type", "Tester__type"].map((name) => Object.assign(tool(name), { source: "custom:ui-tester" }));
    const { remainingCustomTools } = buildFastModeDirectTools({ groups: [], customTools, directPickSuffixes: ["type"] });
    expect(remainingCustomTools.map((t) => t.name)).toEqual(["Tester__type"]);
  });
});
