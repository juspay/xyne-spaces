import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ grants: [] as Array<{ agent: string; server: string; credential: string }>, logins: [] as Array<{ type: string; isOauth: boolean }> }));
vi.mock("./data-plane.js", () => ({ deviceCall: async () => ({ grants: mocks.grants }) }));
vi.mock("./connector-availability.js", () => ({ orgCredentialsFallBack: (_type: string, isOauth?: boolean) => !isOauth }));
vi.mock("../db.js", () => ({
  prisma: {
    agent: { findMany: async () => [{ id: "a1", slug: "one", name: "One", config: {} }, { id: "a2", slug: "two", name: "Two", config: {} }, { id: "a3", slug: "two-b", name: "Two", config: {} }] },
    subagentMcpConnection: { findMany: async () => [{ subagentDefinitionId: "s1", mcpServer: { type: "github" } }] },
    globalMcpCredentials: { findMany: async () => mocks.logins.map((mcpServer) => ({ mcpServer })) },
    agentMcpConnection: { findMany: async () => [] },
  },
}));

const { grantRequests } = await import("./agent-grants.js");
const ask = () => grantRequests({ orgId: "o1", userId: "admin" });

beforeEach(() => {
  mocks.grants = [];
  mocks.logins = [{ type: "jira", isOauth: false }, { type: "google", isOauth: true }];
});

it("lists the org's own logins once, not for each agent, and never one each person signs in to", async () => {
  const { shared, requests } = await ask();
  expect(shared).toEqual([{ server: "jira", saved: true, everyAgent: false, agents: [] }]);
  expect(requests.map((r) => [r.agentId, r.grants])).toEqual(["a1", "a2", "a3"].map((id) => [id, [{ server: "github", credential: "subagent:s1" }]]));
});

it("says who may use each, also one whose login is gone, without deleted agents or other connections", async () => {
  mocks.grants = [
    { agent: "*", server: "jira", credential: "global" },
    { agent: "a1", server: "jira", credential: "global" },
    { agent: "a2", server: "slack", credential: "global" },
    { agent: "deleted", server: "linear", credential: "global" },
    { agent: "a1", server: "github", credential: "subagent:s1" },
  ];
  expect((await ask()).shared).toEqual([
    { server: "jira", saved: true, everyAgent: true, agents: ["a1"] },
    { server: "slack", saved: false, everyAgent: false, agents: ["a2"] },
  ]);
});

it("tells agents of one name apart by slug", async () => {
  expect((await ask()).names).toEqual({ a1: "One", a2: "Two (@two)", a3: "Two (@two-b)" });
});
