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
const { servicePrincipal } = await import("../acl/identity.js");
const { appEventSender, beforeSender } = await import("../routes/webhook-acl.js");
const { findAgentInstall, getAgentAuth, shareGrantsWithBot } = await import("./spaces-agent-client.js");

const install = { appId: "app-1", workspaceId: "ws-1", botUserId: "bot-1" };
let db: ReturnType<typeof memoryDb>;

beforeEach(() => {
  m.linked = false;
  m.fetch.mockReset();
  db = memoryDb({
    Organization: [{ id: "org-1", status: "ACTIVE" }],
    User: [{ id: "claw-user-1", orgId: "org-1" }],
    OrgMember: [{ id: "m1", userId: "claw-user-1", orgId: "org-1", leftAt: null }],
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

describe("an install Spaces says is gone", () => {
  it.each(["xyne-spaces", "run-lookup"] as const)("is forgotten whoever asked for the token (%s)", async (name) => {
    m.fetch.mockResolvedValue(new Response(JSON.stringify({ error: "gone" }), { status: 404 }));
    await expect(runAs(servicePrincipal(name), () => getAgentAuth(install))).rejects.toMatchObject({ status: 404 });
    expect(db.tables["AgentSpacesInstall"]).toEqual([]);
  });
});

describe("the collections an agent is granted", () => {
  const share = (agent: object) => {
    m.client = { agent: { findUnique: async () => ({ spacesAppId: null, kbScope: "COLLECTIONS", collections: [{ collectionId: "c1" }, { collectionId: "c1" }], ...agent }) } };
    return shareGrantsWithBot("person-session", "agent-1");
  };

  it("are shared with its bot as the person who saved them, and a refusal doesn't fail the save", async () => {
    m.fetch.mockResolvedValue(new Response("{}", { status: 500 }));
    await share({ spacesAppId: "app-1" });
    const [url, init] = m.fetch.mock.calls[0]!;
    expect(url).toMatch(/\/api\/claw-agents\/share-collections$/);
    expect(JSON.parse(init.body)).toEqual({ appId: "app-1", collectionIds: ["c1"] });
    expect(Object.values(init.headers)).toContain("person-session");
  });

  it("are not shared before it has a bot, and stop being shared when it reads as the user or has none left", async () => {
    await share({});
    expect(m.fetch).not.toHaveBeenCalled();
    m.fetch.mockImplementation(async () => new Response("{}", { status: 200 }));
    await share({ spacesAppId: "app-1", kbScope: "USER" });
    await share({ spacesAppId: "app-1", collections: [] });
    expect(m.fetch.mock.calls.map(([, init]) => JSON.parse(init.body).collectionIds)).toEqual([[], []]);
  });
});
