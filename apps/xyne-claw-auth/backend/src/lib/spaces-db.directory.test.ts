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
    user: { findUnique: vi.fn(async () => ({ id: "claw-1", orgId: "org-1" })) },
    userSurfaceIdentity: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => m.synced) },
    agentSpacesInstall: { findFirst: vi.fn(async () => m.bot) },
    connectedSurface: { findMany: vi.fn(async () => [{ surfaceTenantId: "ws1" }]) },
    surfaceTenantLink: { findMany: vi.fn(async () => [{ surfaceTenantId: "ws1" }]) },
  },
}));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

import { runAs } from "../acl/principal.js";
import { prisma } from "../db.js";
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

  it("inside a user's run, their workspace is the one the run started in", async () => {
    m.synced = { surfaceWorkspaceId: "ws1" };
    const run = { kind: "run" as const, userId: "u1", ids: ["u1"], orgId: "o1", sessionId: "s1", agentSlug: "a", workspaceId: "ws-run" };
    const asked = async (userId: string, named?: string) => {
      await runAs(run, () => getWorkspaceIdForUser(userId, "mcp-runner", named));
      return vi.mocked(prisma.userSurfaceIdentity.findFirst).mock.lastCall?.[0]?.where?.surfaceWorkspaceId;
    };
    expect(await asked("u1")).toBe("ws-run");
    expect(await asked("u1", "ws-named")).toBe("ws-named");
    expect(await asked("u2")).toBeUndefined();
  });

  it("a user with no link to a workspace has none, also when their org has just one", async () => {
    expect(await getWorkspaceIdForUser("claw-1")).toBeNull();
    expect(await getWorkspaceIdForUser("claw-1", "unknown", "ws2")).toBeNull();
  });

  describe("a user who is signing in", () => {
    const signedIn = () => getSpacesUserById("u1", "require-auth", { signedInTo: "ws1" });
    const answer = { id: "u1", email: "a@x.io", name: "Ada", spacesOrgMemberId: "m1", workspaceId: "ws1", spacesOrgId: "o1" };

    it("is read by their own id, with the workspace's status and org", async () => {
      m.service.mockResolvedValueOnce({ ...answer, workspaceStatus: "ACTIVE", spacesOrgName: "Acme" });
      expect(await signedIn()).toEqual({ ...answer, workspaceStatus: "ACTIVE", spacesOrgName: "Acme" });
      expect(m.service).toHaveBeenCalledWith("POST", "/api/internal/claw/user-profile", { userId: "u1" }, 4_000);
      expect(m.calls).toEqual([]);
    });

    it("without a workspace status, leaves the workspace's org out; without a name, uses the email", async () => {
      m.service.mockResolvedValueOnce({ ...answer, name: "" });
      expect(await signedIn()).toMatchObject({ name: "a@x.io", spacesOrgId: null, workspaceStatus: null });
    });

    it("is null when Spaces has no such user, and throws when it could not say", async () => {
      m.service.mockRejectedValueOnce(new m.SpacesAgentError("User not found", 404));
      expect(await signedIn()).toBeNull();
      m.service.mockRejectedValueOnce(new m.SpacesAgentError("Internal error", 500));
      await expect(signedIn()).rejects.toThrow("Internal error");
      m.service.mockResolvedValueOnce({ ...answer, id: "someone-else" });
      await expect(signedIn()).rejects.toThrow("unexpected profile");
      m.service.mockResolvedValueOnce({ ...answer, email: "" });
      await expect(signedIn()).rejects.toThrow("unexpected profile");
    });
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
