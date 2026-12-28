import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { renderClaudeProjectZip } from "./session-export.js";

describe("renderClaudeProjectZip", () => {
  it("names an exact version of every MCP package in .mcp.json", async () => {
    const zip = await JSZip.loadAsync(await renderClaudeProjectZip({ agent: { slug: "a", name: "A", systemPrompt: "" }, skills: [], runs: [], sessionId: "s-1" } as never));
    const config = JSON.parse(await zip.file(".mcp.json")!.async("string")) as Record<"mcpServers" | "_disabled", Record<string, { command: string; args: string[] }>>;
    const servers = [...Object.values(config.mcpServers), ...Object.values(config._disabled)];
    expect(servers).toHaveLength(6);
    for (const { command, args } of servers) {
      const pkg = args.find((arg) => arg !== "-y");
      expect(pkg).toMatch(command === "uvx" ? /==\d+\.\d+\.\d+$/ : /.@\d+\.\d+\.\d+$/);
    }
  });
});
