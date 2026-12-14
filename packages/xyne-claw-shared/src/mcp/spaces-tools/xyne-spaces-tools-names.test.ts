/** Compares xyne-claw-shared/mcp/spaces-tool-names with the tools of xyne-spaces-tools.ts. */
import { describe, expect, it } from "vitest";
import { SPACES_DIRECT_VESPA_TOOL_NAMES, spacesMcpToolNames } from "../spaces-tool-names.js";
import { xyneSpacesAdapter } from "../connectors/adapters/xyne-spaces.js";
import { xyneSpacesAppToolsAdapter } from "../connectors/adapters/xyne-spaces-app-tools.js";

describe("spaces tool name list", () => {
  it("matches the tools, the Vespa tools included", async () => {
    const { tools } = await import("./xyne-spaces-tools.js");
    expect(spacesMcpToolNames()).toEqual(tools.map((t) => t.name));
    expect(spacesMcpToolNames()).toEqual(expect.arrayContaining([...SPACES_DIRECT_VESPA_TOOL_NAMES]));
  });

  it("runs the Vespa tools without approval on both Spaces adapters", () => {
    for (const adapter of [xyneSpacesAdapter, xyneSpacesAppToolsAdapter]) expect(adapter.readTools).toEqual(expect.arrayContaining([...SPACES_DIRECT_VESPA_TOOL_NAMES]));
  });
});
