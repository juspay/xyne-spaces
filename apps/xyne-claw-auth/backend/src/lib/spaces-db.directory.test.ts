import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  calls: [] as Array<{ auth: unknown; path: string }>,
  respond: (_p: string): unknown => ({}),
  synced: null as { surfaceWorkspaceId: string } | null,
  bot: null as { workspaceId: string } | null,
  service: vi.fn(),
  SpacesAgentError: class extends Error { constructor(message: string, public status: number) { super(message); } },
}));
vi.mock("./spaces-agent-client.js", () => ({
  agentCallsConfigured: () => true,
  serviceCall: m.service,
  SpacesAgentError: m.SpacesAgentError,
  agentDirectoryGet: vi.fn(async (auth: unknown, path: string, query: Record<string, string> = {}) => {
    const full = Object.keys(query).length ? `${path}?${new URLSearchParams(query).toString()}` : path;
    m.calls.push({ auth, path: full });
    return m.respond(full);
  }),
}));
vi.mock("../surfaces/spaces/client.js", () => ({ spacesAppFetch: vi.fn(async () => ({ channelId: "dm1" })) }));
vi.mock("../db.js", () => ({
  prisma: {
    user: { findUnique: vi.fn(async () => null) },
    userSurfaceIdentity: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => m.synced) },
    agentSpacesInstall: { findFirst: vi.fn(async () => m.bot) },
  },
}));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

import { getSpacesGroupByAlias, getSpacesUserById, getSpacesUsersByName, getWorkspaceIdForUser } from "./spaces-db.js";

beforeEach(() => { m.calls = []; m.synced = null; m.bot = null; });

describe("Spaces directory (as the agent's bot, never across workspaces)", () => {
  it("a user's workspace comes from claw-auth's own records, not from Spaces", async () => {
    m.synced = { surfaceWorkspaceId: "ws1" };
    expect(await getWorkspaceIdForUser("u1")).toBe("ws1");
    m.synced = null;
    m.bot = { workspaceId: "ws2" };
    expect(await getWorkspaceIdForUser("bot1")).toBe("ws2");
    expect(m.calls).toEqual([]);
  });

  it("reads the profile of a user who just signed in by their own id, without the workspace's org", async () => {
    m.service.mockResolvedValueOnce({ id: "u1", email: "a@x.io", name: "Ada", spacesOrgMemberId: "m1", workspaceId: "ws1", spacesOrgId: "o1" });
    expect(await getSpacesUserById("u1", "require-auth", "sign-in")).toEqual({
      id: "u1", email: "a@x.io", name: "Ada", spacesOrgMemberId: "m1", workspaceId: "ws1", spacesOrgId: null, workspaceStatus: null, spacesOrgName: null,
    });
    expect(m.service).toHaveBeenCalledWith("POST", "/api/internal/claw/user-profile", { userId: "u1" });
    m.service.mockResolvedValueOnce({ id: "someone-else", email: "b@x.io", name: "Bob" });
    expect(await getSpacesUserById("u1", "require-auth", "sign-in")).toBeNull();
    m.service.mockRejectedValueOnce(new m.SpacesAgentError("User not found", 404));
    expect(await getSpacesUserById("u1", "require-auth", "sign-in")).toBeNull();
    expect(m.calls).toEqual([]);
  });

  it("otherwise looks a user up only through an agent's directory", async () => {
    m.respond = () => ({ user: { id: "u1", email: "a@x.io", name: "Ada", spacesOrgMemberId: null, workspaceId: "ws1", spacesOrgId: "o1" } });
    expect(await getSpacesUserById("u1")).toBeNull();
    const auth = { clawAgentId: "a1", workspaceId: "ws1" };
    expect((await getSpacesUserById("u1", "unknown", auth))?.workspaceId).toBe("ws1");
    expect(m.calls).toEqual([{ auth, path: "/users/u1" }]);
  });

  it("mention lookups go to the directory for the agent's install", async () => {
    m.respond = (p) => (p.startsWith("/groups") ? { groups: [{ id: "g1", name: "G", alias: "g" }] } : { users: [{ id: "u1", name: "Ada" }] });
    const auth = { clawAgentId: "a1", workspaceId: "ws1" };
    expect(await getSpacesUsersByName("Ada", auth)).toEqual([{ id: "u1", name: "Ada" }]);
    expect(await getSpacesGroupByAlias("g", auth)).toHaveLength(1);
    expect(m.calls.map((c) => c.path)).toEqual(["/users?name=Ada", "/groups?alias=g"]);
  });

  it("a miss is empty, not an error", async () => {
    m.respond = () => null;
    expect(await getSpacesUsersByName("Nobody", { clawAgentId: "a1", workspaceId: "ws1" })).toEqual([]);
  });
});
