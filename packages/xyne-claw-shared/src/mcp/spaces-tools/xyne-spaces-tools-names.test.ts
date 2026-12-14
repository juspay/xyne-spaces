/** Compares xyne-claw-shared/mcp/spaces-tool-names with the tools of xyne-spaces-tools.ts. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { SPACES_DIRECT_VESPA_TOOL_NAMES, spacesMcpToolNames } from "../spaces-tool-names.js";
import { xyneSpacesAdapter } from "../connectors/adapters/xyne-spaces.js";
import { xyneSpacesAppToolsAdapter } from "../connectors/adapters/xyne-spaces-app-tools.js";

async function realToolNames(directVespa: boolean): Promise<string[]> {
  vi.resetModules();
  process.env["DIRECT_VESPA_SEARCH"] = directVespa ? "true" : "";
  const { tools } = await import("./xyne-spaces-tools.js");
  return tools.map((t) => t.name);
}

describe("spaces tool name list", () => {
  afterEach(() => {
    delete process.env["DIRECT_VESPA_SEARCH"];
  });

  it("matches the tools with direct Vespa search off", async () => {
    expect(spacesMcpToolNames(false)).toEqual(await realToolNames(false));
  });

  it("matches the tools with direct Vespa search on", async () => {
    expect(spacesMcpToolNames(true)).toEqual(await realToolNames(true));
  });

  it("runs the direct Vespa tools without approval on both Spaces adapters", () => {
    for (const adapter of [xyneSpacesAdapter, xyneSpacesAppToolsAdapter]) expect(adapter.readTools).toEqual(expect.arrayContaining([...SPACES_DIRECT_VESPA_TOOL_NAMES]));
  });
});
