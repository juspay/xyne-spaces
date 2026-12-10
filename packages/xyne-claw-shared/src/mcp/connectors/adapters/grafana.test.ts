import { afterEach, describe, expect, it, vi } from "vitest";

import { GRAFANA_MCP_VERSION, grafanaAdapter } from "./grafana.js";

const creds = { url: "https://grafana.example.com", token: "glsa_x" };

afterEach(() => vi.unstubAllEnvs());

describe("grafana MCP launch", () => {
  it("launches the pinned version through uvx (installed in the MCP service image)", () => {
    const { cmd, args } = grafanaAdapter.buildCommand(creds);
    expect(cmd).toBe("uvx");
    expect(args.slice(0, 2)).toEqual([`mcp-grafana==${GRAFANA_MCP_VERSION}`, "--enabled-tools"]);
  });
});
