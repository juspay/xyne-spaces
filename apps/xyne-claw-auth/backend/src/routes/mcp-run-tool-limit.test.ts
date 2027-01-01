import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const mcpSrc = readFileSync(resolve(here, "./mcp.ts"), "utf8");

// A run with a tool limit (lib/run-tool-limit-note.ts): mcp.ts can't be imported here, so these pin
// the pieces that keep claw-auth's listing and call gates within the limit.

describe("a limited run at the MCP gates", () => {
  it("narrows the effective tools config, surface defaults and SDLC tools included", () => {
    const gate = mcpSrc.slice(mcpSrc.indexOf("async function withSurfaceDefaultToolsConfig("), mcpSrc.indexOf("async function surfaceDefaultToolsConfig("));
    expect(gate).toContain("await runToolLimitFor(sessionId)");
    expect(gate).toContain("limit ? limitToolsConfig(effective, limit) : effective");
  });

  it("keeps only its listed custom subagents' tools callable through the subagent escape hatch", () => {
    const loader = mcpSrc.slice(mcpSrc.indexOf("async function loadSessionAgentToolsContext("), mcpSrc.indexOf("function logGlobalServerExcludedOnce("));
    expect(loader).toContain("runToolLimitAllows(limit, \"subagents\", name)");
    const calls = mcpSrc.match(/await loadSessionAgentToolsContext\([^)]*\)/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call).toMatch(/sessionId\)$/);
  });

  it("lists and searches the knowledge base only as far as the limit allows", () => {
    expect(mcpSrc).toContain("(isUserScoped || kbCount > 0) && limitAllowsKnowledge");
    expect(mcpSrc).toContain("knowledgeBaseDispatch(userId, agentSlug, tool, req.params.sessionId, await runToolLimitFor(req.params.sessionId), sessionAgentOrgId)");
  });
});
