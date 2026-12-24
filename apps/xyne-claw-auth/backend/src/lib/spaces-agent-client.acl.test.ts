import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ client: {} as object, fetch: vi.fn(), linked: false }));
vi.mock("../db.js", () => ({ prisma: new Proxy({}, { get: (_t, key) => (m.client as Record<PropertyKey, unknown>)[key] }) }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("./safe-fetch.js", () => ({ internalFetch: m.fetch }));
vi.mock("./service-assertion.js", async (original) => ({
  ...(await original<object>()), serviceSigningConfigured: () => true, signServiceAssertion: () => "assertion",
}));
// Links a person as the real one does: by asking Spaces who they are, through the agent's install.
vi.mock("./users-jit.js", () => ({
  userIdAliasesFor: async (id: string) => [id],
  orgIdForSpacesUser: vi.fn(),
  resolveClawUserIdForSpacesIdentity: async () => (m.linked ? "claw-user-1" : undefined),
  ensureUserExists: async (id: string, _caller: string, _org: string, via: never) => {
    const { agentDirectoryGet } = await import("./spaces-agent-client.js");
    m.linked = !!(await agentDirectoryGet(via, `/users/${id}`));
    return m.linked;
  },
}));

const { memoryDb } = await import("../acl/memory-db.testkit.js");
const { currentPrincipal, runAs } = await import("../acl/principal.js");
const { agentPrincipal, servicePrincipal } = await import("../acl/identity.js");
const { appEventSender, beforeSender } = await import("../routes/webhook-acl.js");
const { findAgentInstall, getAgentAuth, personClawUserToken, recordAgentInstall } = await import("./spaces-agent-client.js");

const install = { appId: "app-1", workspaceId: "ws-1", botUserId: "bot-1" };
let db: ReturnType<typeof memoryDb>;

beforeEach(() => {
  m.linked = false;
  m.fetch.mockReset();
  db = memoryDb({
    Organization: [{ id: "org-1", status: "ACTIVE" }],
    User: [{ id: "claw-user-1", orgId: "org-1", org: { status: "ACTIVE" } }],
    Agent: [{ id: "agent-1", slug: "helper", orgId: "org-1", spacesAppId: "app-1" }],
    AgentSpacesInstall: [{ id: "i1", agentId: "agent-1", ...install }],
  });
  m.client = db.client;
});

describe("the first message from someone with no Claw account", () => {
  it("links them through the agent's install, and the event acts as them", async () => {
    m.fetch.mockResolvedValue(new Response(JSON.stringify({ user: { id: "u1" } }), { status: 200, headers: { "content-type": "application/json" } }));
    const event = { spacesUserId: "u1", workspaceId: "ws-1", appId: "app-1" } as Parameters<typeof appEventSender>[0];
    expect(currentPrincipal()).toBeUndefined();
    expect(await appEventSender(event, { id: "agent-1", orgId: "org-1" })).toMatchObject({ kind: "user", userId: "claw-user-1", orgId: "org-1" });
    expect(m.fetch).toHaveBeenCalledTimes(1);
  });

  it("the setup notice can read the install to post as the agent's bot", async () => {
    expect(await beforeSender(() => findAgentInstall("agent-1", "ws-1"))).toMatchObject(install);
    await expect(findAgentInstall("agent-1", "ws-1")).rejects.toThrow(/no principal/);
  });
});

describe("an install's public-only token", () => {
  const asked = () => m.fetch.mock.calls.map(([, init]) => (({ read, forUser }) => read && `${read} ${forUser}`)(JSON.parse((init as { body: string }).body) as { read?: string; forUser?: string }));
  const spacesAnswers = (knowsPublic: boolean) =>
    m.fetch.mockImplementation(async (_url: string, init: { body: string }) => {
      const read = knowsPublic ? (JSON.parse(init.body) as { read?: string }).read : undefined;
      return new Response(JSON.stringify({ token: read ? `public ${(JSON.parse(init.body) as { forUser?: string }).forUser}` : "full", expiresAt: Date.now() / 1000 + 600, botUserId: "bot-1", ...(read ? { read } : {}) }), { status: 200 });
    });
  const tokenOf = async (publicFor?: string) => (await getAgentAuth(install, { publicFor })).agentToken;

  // Adding the agent again drops every token another test kept.
  beforeEach(() => runAs(agentPrincipal("org-1", "helper"), () => recordAgentInstall("agent-1", install)));

  it("is asked for per person and kept apart from the full one and from another person's", async () => {
    spacesAnswers(true);
    const twice = async () => [await tokenOf(), await tokenOf("u1"), await tokenOf("u2")];
    expect([...(await twice()), ...(await twice())]).toEqual(["full", "public u1", "public u2", "full", "public u1", "public u2"]);
    expect(asked()).toEqual([undefined, "public u1", "public u2"]);
  });

  it("is what a run gets that may read only public content", async () => {
    spacesAnswers(true);
    const { resolveAgentSpacesAuth } = await import("../surfaces/spaces/user-auth.js");
    const authFor = (publicFor?: string) =>
      runAs(agentPrincipal("org-1", "helper"), () => resolveAgentSpacesAuth({ clawAgentId: "agent-1", userId: "claw-user-1", workspaceId: "ws-1", publicFor }));
    expect((await authFor("u1"))?.agentToken).toBe("public u1");
    expect((await authFor())?.agentToken).toBe("full");
  });

  it("is refused when Spaces answers with the full one, and that one is never kept as public", async () => {
    spacesAnswers(false);
    await expect(tokenOf("u1")).rejects.toMatchObject({ status: 501 });
    spacesAnswers(true);
    expect(await tokenOf("u1")).toBe("public u1");
  });
});

describe("the Claw user token of a person on the chat page", () => {
  it("is asked for with their Claw session token, and is missing when Spaces refuses", async () => {
    m.fetch.mockResolvedValueOnce(new Response(JSON.stringify({ token: "theirs" }), { status: 200 }));
    expect(await personClawUserToken("their-session")).toBe("theirs");
    const [url, init] = m.fetch.mock.calls[0] as [string, { method: string; headers: Record<string, string> }];
    expect([init.method, new URL(url).pathname]).toEqual(["POST", "/api/claw-agents/user-token"]);
    expect(Object.values(init.headers)).toContain("their-session");
    m.fetch.mockResolvedValueOnce(new Response("{}", { status: 503 }));
    expect(await personClawUserToken("their-session")).toBeUndefined();
  });
});

describe("an install Spaces says is gone", () => {
  it.each(["xyne-spaces", "run-lookup"] as const)("is forgotten whoever asked for the token (%s)", async (name) => {
    m.fetch.mockResolvedValue(new Response(JSON.stringify({ error: "gone" }), { status: 404 }));
    await expect(runAs(servicePrincipal(name), () => getAgentAuth(install))).rejects.toMatchObject({ status: 404 });
    expect(db.tables["AgentSpacesInstall"]).toEqual([]);
  });
});
