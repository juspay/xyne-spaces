import { describe, expect, it, vi } from "vitest";
import { getAllCustomTools } from "xyne-claw-shared";
import { connectorToolsFor } from "xyne-claw-shared/mcp/connector-tools/index";
import { listSpacesServerTools } from "xyne-claw-shared/mcp/spaces-tools/servers";
import { WEBFETCH_TOOLS } from "xyne-claw-shared/mcp/webfetch-tools";
import { ORCHESTRATOR_TOOLS } from "./mcp/adapters/orchestrator.js";
import { recordServerTools } from "./tool-sync.js";

const upsert = vi.hoisted(() => vi.fn());
vi.mock("./db.js", () => ({ prisma: { tool: { upsert, findMany: async () => [], deleteMany: async () => ({ count: 0 }) } } }));
vi.mock("./services/tool-index/index.js", () => ({ syncToolsToIndexBestEffort: vi.fn(), removeToolFromIndexBestEffort: vi.fn() }));

describe("catalog descriptions", () => {
  it.each([
    ["xyne-spaces", listSpacesServerTools("xyne-spaces-server")[0]!],
    ["xyne-spaces-app-tools", listSpacesServerTools("xyne-spaces-app-tools-server")[0]!],
    ["knowledge-base", listSpacesServerTools("knowledge-base-server")[0]!],
    ["mcp-builtin", WEBFETCH_TOOLS[0]!],
    ["claw-builtin", ORCHESTRATOR_TOOLS[0]!],
    ["github", connectorToolsFor("github")[0]!],
    ["twitter", { name: "search_tweets", description: "Search recent tweets (last 7 days) matching a query." }],
    ["x-news", { name: "search_tweets", description: "Search recent public X/Twitter posts matching a query (read-only)." }],
    ...["google", "microsoft"].map((server) => {
      const tool = getAllCustomTools().find((t) => t.source === `custom:${server}`)!;
      return [server, { name: tool.slug, description: tool.description }] as const;
    }),
    ["xyne-spaces", { name: "unlisted", description: "" }],
    ["external", { name: "search_tweets", description: "Service description" }],
  ] as const)("stores the server's definition for %s on create and update", async (server, { name, description }) => {
    upsert.mockClear();
    const inputSchema = { type: "object" };
    await recordServerTools(server, [{ name, description: "Service description", inputSchema }], { prune: true });
    const expected = expect.objectContaining({ name, description, inputSchema });
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ create: expected, update: expected }));
  });
});
