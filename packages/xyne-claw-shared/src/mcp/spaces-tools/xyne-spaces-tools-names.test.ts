/** Compares xyne-claw-shared/mcp/spaces-tool-names with the tools of xyne-spaces-tools.ts. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { SPACES_BRAIN_TOOL_NAMES, SPACES_DIRECT_VESPA_TOOL_NAMES, spacesMcpToolNames } from "../spaces-tool-names.js";
import { xyneSpacesAdapter } from "../connectors/adapters/xyne-spaces.js";
import { xyneSpacesAppToolsAdapter } from "../connectors/adapters/xyne-spaces-app-tools.js";
import { SDLC_TOOL_CAPABILITIES } from "../../sdlc/registry.js";

describe("spaces tool name list", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("matches the tools, the Vespa tools included", async () => {
    const { tools } = await import("./xyne-spaces-tools.js");
    expect(spacesMcpToolNames()).toEqual(tools.map((t) => t.name));
    expect(spacesMcpToolNames()).toEqual(expect.arrayContaining([...SPACES_DIRECT_VESPA_TOOL_NAMES]));
  });

  it("lists the brain tools only with BRAIN_SEARCH on", async () => {
    vi.stubEnv("BRAIN_SEARCH", "true");
    vi.resetModules();
    const { tools } = await import("./xyne-spaces-tools.js");
    expect(tools.map((t) => t.name)).toEqual(spacesMcpToolNames(true));
    expect(spacesMcpToolNames(true)).toEqual(expect.arrayContaining([...SPACES_BRAIN_TOOL_NAMES]));
    expect(spacesMcpToolNames(false)).not.toEqual(expect.arrayContaining([SPACES_BRAIN_TOOL_NAMES[0]]));
  });

  it("runs the Vespa tools without approval on both Spaces adapters", () => {
    for (const adapter of [xyneSpacesAdapter, xyneSpacesAppToolsAdapter]) expect(adapter.readTools).toEqual(expect.arrayContaining([...SPACES_DIRECT_VESPA_TOOL_NAMES]));
  });

  it("runs the brain tools without approval for a user", () => {
    expect(xyneSpacesAdapter.readTools).toEqual(expect.arrayContaining([...SPACES_BRAIN_TOOL_NAMES]));
  });

  it("asks before an SDLC write made as a user, and runs the SDLC reads", () => {
    const direct = SDLC_TOOL_CAPABILITIES.filter((tool) => tool.transport === "direct");
    for (const tool of direct) {
      expect(xyneSpacesAdapter.readTools?.includes(tool.name) ?? false, tool.name).toBe(tool.mutation !== "write");
      expect(xyneSpacesAdapter.writeTools?.includes(tool.name) ?? false, tool.name).toBe(tool.mutation === "write");
    }
  });
});
