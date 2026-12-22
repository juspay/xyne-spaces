import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = {
  user: { findUnique: vi.fn(async () => ({ orgId: "org-user" }) as { orgId: string } | null) },
  userMcpConnection: { findMany: vi.fn(async () => [] as unknown[]) },
  mcpServer: { findMany: vi.fn(async () => [] as unknown[]) },
  agentMcpConnection: { findMany: vi.fn(async (_args: unknown) => [] as unknown[]) },
};
vi.mock("../db.js", () => ({ prisma }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../routes/oauth-token.js", () => ({ isOAuthConnector: (type: string, isOauth?: boolean) => isOauth === true || type === "google" }));

const { availabilityForServerIds, availableServerTypes } = await import("./connector-availability.js");

beforeEach(() => {
  for (const model of Object.values(prisma)) for (const fn of Object.values(model)) (fn as ReturnType<typeof vi.fn>).mockClear();
  prisma.agentMcpConnection.findMany.mockResolvedValue([]);
  prisma.mcpServer.findMany.mockResolvedValue([]);
});

describe("availabilityForServerIds", () => {
  it("reports connectors the run's agent has credentials for", async () => {
    prisma.agentMcpConnection.findMany.mockResolvedValue([{ mcpServerId: "srv-grafana" }]);

    const out = await availabilityForServerIds("user-1", ["srv-grafana", "srv-figma"], { agentSlug: "infra-doctor", agentOrgId: "org-agent" });

    expect([...out.agent]).toEqual(["srv-grafana"]);
    expect(prisma.agentMcpConnection.findMany).toHaveBeenCalledWith({
      where: { mcpServerId: { in: ["srv-grafana", "srv-figma"] }, agent: { slug: "infra-doctor", orgId: "org-agent" } },
      select: { mcpServerId: true },
    });
  });

  it("falls back to the user's org for the agent, and skips the agent lookup without an agent", async () => {
    await availabilityForServerIds("user-1", ["srv-grafana"], { agentSlug: "infra-doctor" });
    const query = prisma.agentMcpConnection.findMany.mock.calls[0]?.[0] as { where: { agent: unknown } } | undefined;
    expect(query?.where.agent).toEqual({ slug: "infra-doctor", orgId: "org-user" });

    prisma.agentMcpConnection.findMany.mockClear();
    const out = await availabilityForServerIds("user-1", ["srv-grafana"]);
    expect(prisma.agentMcpConnection.findMany).not.toHaveBeenCalled();
    expect(out.agent.size).toBe(0);
  });
});

describe("org credentials", () => {
  it("count the run's org's own row as its opt-in, except for a connector that uses each person's own login", async () => {
    prisma.mcpServer.findMany.mockResolvedValue([
      { id: "srv-grafana", type: "grafana", isOauth: false },
      { id: "srv-google", type: "google", isOauth: false },
      { id: "srv-notion", type: "notion-remote", isOauth: true },
      { id: "srv-spaces", type: "xyne-spaces", isOauth: false },
    ]);

    const byId = await availabilityForServerIds("user-1", ["srv-grafana", "srv-google", "srv-notion", "srv-spaces"], { agentOrgId: "org-agent" });
    const byType = await availableServerTypes("user-1", ["grafana", "google", "notion-remote", "xyne-spaces"]);

    expect([...byId.org]).toEqual(["srv-grafana"]);
    // Every run has Spaces, connected by nobody.
    expect([...byType].sort()).toEqual(["grafana", "xyne-spaces"]);
    const [idQuery, typeQuery] = prisma.mcpServer.findMany.mock.calls.map((c) => (c as unknown[])[0]) as Array<{ where: { globalCredentials: unknown } }>;
    expect(idQuery?.where.globalCredentials).toEqual({ some: { orgId: "org-agent" } });
    expect(typeQuery?.where.globalCredentials).toEqual({ some: { orgId: "org-user" } });
  });
});

describe("availableServerTypes", () => {
  it("includes the agent's own connector types", async () => {
    prisma.agentMcpConnection.findMany.mockResolvedValue([{ mcpServer: { type: "grafana" } }]);

    const out = await availableServerTypes("user-1", ["grafana", "figma"], { agentSlug: "infra-doctor" });

    expect([...out]).toEqual(["grafana"]);
  });
});
