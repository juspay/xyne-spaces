import { describe, expect, it, vi } from "vitest";

const rows = [
  { slug: "github__github-list-stargazers", name: "github-list-stargazers", description: "List who starred a repository", source: "mcp:github", inputSchema: {} },
  { slug: "github__list_pull_requests", name: "list_pull_requests", description: "List pull requests in a GitHub repository", source: "mcp:github", inputSchema: {} },
  { slug: "todo-read", name: "Read plan", description: "Read your current plan (todo list)", source: "builtin", inputSchema: {} },
  { slug: "asana__list-tasks", name: "list-tasks", description: "List tasks in a project", source: "mcp:asana", inputSchema: {} },
  { slug: "stars__stargazers", name: "stargazers", description: "Stargazers of a repository", source: "mcp:custom-stars", inputSchema: {} },
];

vi.mock("../../db.js", () => ({
  prisma: {
    tool: { findMany: vi.fn(async ({ where }: { where: { slug?: { in: string[] }; source: { notIn: string[] } } }) =>
      rows.filter((r) => !where.source.notIn.includes(r.source) && (!where.slug || where.slug.in.includes(r.slug)))) },
    agent: { findMany: vi.fn(async () => []) },
    agentTool: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock("../../lib/connector-visibility.js", () => ({
  visibleToolsWhere: async (orgId: string | null) => ({ source: { notIn: orgId === "org-b" ? [] : ["mcp:custom-stars"] } }),
}));
vi.mock("./bank.js", () => ({
  memoryEnabled: () => true,
  ensureToolIndexBank: vi.fn(async () => {
    throw new TypeError("fetch failed");
  }),
  memory: () => ({}),
}));
vi.mock("../../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

const { keywordSearchTools, listTools, searchToolsWithFallback } = await import("./search.js");
const ORG = { orgId: "org-a" };

describe("tool search when the memory backend is down", () => {
  it("falls back to keyword ranking instead of throwing", async () => {
    const out = await searchToolsWithFallback("GitHub OAuth integration tools list repositories stars pull requests", ORG);
    expect(out.ranking).toBe("keyword");
    expect(out.matches.map((m) => m.slug).slice(0, 2).sort()).toEqual(
      ["github__github-list-stargazers", "github__list_pull_requests"].sort(),
    );
    expect(out.matches.every((m) => m.source === "mcp:github" || m.score > 0)).toBe(true);
  });

  it("ignores generic words, so 'list tools' alone matches nothing", async () => {
    expect(await keywordSearchTools("list tools", ORG)).toEqual([]);
  });

  it("ranks a name hit above a description hit", async () => {
    const out = await keywordSearchTools("stargazers repository", ORG);
    expect(out[0]!.slug).toBe("github__github-list-stargazers");
  });
});

describe("whose tools are found", () => {
  it.each([["org-b", true], ["org-a", false], [null, false]])("for %s, org-b's connector is found: %s", async (orgId, found) => {
    const slugs = (tools: Array<{ slug: string }>) => tools.map((t) => t.slug);
    expect(slugs(await keywordSearchTools("stargazers", { orgId })).includes("stars__stargazers")).toBe(found);
    expect(slugs(await listTools({ orgId })).includes("stars__stargazers")).toBe(found);
  });

  it("a tool that isn't shown takes no place in the results", async () => {
    expect((await keywordSearchTools("stargazers", { orgId: "org-a", limit: 1 })).map((t) => t.slug)).toEqual(["github__github-list-stargazers"]);
  });
});
