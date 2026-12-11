import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

// The data plane is configured (config.js reads it at import), and records what it seals.
const sealed = vi.hoisted(() => {
  process.env["CLAW_DATA_PLANE_URL"] = "http://plane";
  return [] as unknown[][];
});
vi.mock("../lib/data-plane.js", () => ({
  sealClawUserEnvelope: async (...args: unknown[]) => (sealed.push(args), "ENC:v1|tk-1|sealed"),
}));
vi.mock("../lib/internal-call.js", () => ({ serviceCallsConfigured: () => false, runtimeAuthHeaders: () => ({}) }));
vi.mock("../lib/mention-lookups.js", () => ({ buildSpacesMentionLookupsDb: () => ({}) }));
vi.mock("../lib/spaces-db.js", () => ({ spacesDbAvailable: () => false, getWorkspaceIdForUser: async () => null }));

const { callSpacesToolInProcess, listSpacesToolsInProcess, runsInProcess } = await import("./spaces-in-process.js");
const { serversHost } = await import("xyne-claw-shared/mcp/spaces-tools/host");

const launch = (env: Record<string, string>) => ({ transport: "stdio" as const, cmd: "xyne-mcp-server", args: ["xyne-spaces-app-tools-server"], env });

afterEach(() => {
  delete process.env["XYNE_SPACES_APP_TOKEN"];
});
afterAll(() => {
  delete process.env["CLAW_DATA_PLANE_URL"];
});

describe("Spaces servers in claw-auth", () => {
  it("runs only the Spaces family in-process", () => {
    expect(["xyne-spaces", "xyne-dashboard", "xyne-spaces-app-tools"].every(runsInProcess)).toBe(true);
    expect(runsInProcess("github")).toBe(false);
  });

  it("lists the server's tools", () => {
    const names = listSpacesToolsInProcess("xyne-spaces-app-tools", launch({})).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["ping", "apps-send-message"]));
  });

  it("never takes a token from claw-auth's own environment", async () => {
    process.env["XYNE_SPACES_APP_TOKEN"] = "claw-auth-env-token";
    const result = await callSpacesToolInProcess("xyne-spaces-app-tools", launch({ XYNE_SPACES_URL: "https://spaces.example" }), "apps-send-message", { content: "hi", channelId: "c1" });
    expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("XYNE_SPACES_APP_TOKEN or XYNE_SPACES_URL not set") }] });
  });

  it("has the data plane seal the Spaces tools' calls as the run's user", async () => {
    expect(await serversHost().sealClawUserEnvelope?.("jwt-1", { title: "t" })).toBe("ENC:v1|tk-1|sealed");
    expect(sealed).toEqual([["jwt-1", { title: "t" }]]);
  });

  it("answers ping without any credentials", async () => {
    expect(await callSpacesToolInProcess("xyne-spaces-app-tools", launch({}), "ping", {})).toEqual({ content: [{ type: "text", text: "ok" }] });
  });
});
