import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Link = { userId: string; orgId: string };
const m = vi.hoisted(() => ({
  links: new Map<string, { userId: string; orgId: string }>(),
  users: new Map<string, { id: string }>(),
  /** What is stored for the workspace, and what registering it from Spaces' facts gives. */
  stored: { kind: "active", orgId: "org-1" } as { kind: string; orgId?: string },
  registered: { kind: "unmapped" } as { kind: string; orgId?: string },
  orgActive: true,
  taken: null as { userId: string; orgId: string } | null,
  facts: [] as unknown[],
  profile: vi.fn(),
  findLink: vi.fn(),
}));

vi.mock("./spaces-db.js", () => ({ getSpacesUserById: m.profile }));
vi.mock("./identity-resolution.js", () => ({ resolveSurfacePerson: vi.fn(async () => ({ kind: "create" })) }));
vi.mock("./spaces-mapping.js", () => ({
  resolveWorkspaceOrg: vi.fn(async (_ws: string, facts: unknown) => { m.facts.push(facts); return facts ? m.registered : m.stored; }),
}));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../db.js", () => ({
  prisma: {
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => m.users.get(where.id) ?? null),
      create: vi.fn(async ({ data }: { data: { id: string } }) => { m.users.set(data.id, data); return data; }),
    },
    organization: { findFirst: vi.fn(async () => ({ id: "default-org" })), findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (m.orgActive ? { id: where.id } : null)) },
    orgMember: { upsert: vi.fn(async () => ({})) },
    surface: { findUnique: vi.fn(async () => ({ id: "spaces", key: "spaces" })) },
    userSurfaceIdentity: {
      findFirst: m.findLink,
      findUnique: vi.fn(async () => m.taken),
      upsert: vi.fn(async ({ create }: { create: Link & { surfaceUserId: string } }) => { m.links.set(create.surfaceUserId, create); return create; }),
    },
  },
}));

import { ensureUserExists, linkedClawUserId, resolveClawUserIdForSpacesIdentity } from "./users-jit.js";

const signIn = (id: string) => ensureUserExists(id, "require-auth", undefined, { signedInTo: "ws1" });

beforeEach(() => {
  vi.useFakeTimers();
  m.links.clear();
  m.users.clear();
  m.facts = [];
  m.stored = { kind: "active", orgId: "org-1" };
  m.registered = { kind: "unmapped" };
  m.orgActive = true;
  m.taken = null;
  m.findLink.mockReset().mockImplementation(async ({ where }: { where: { surfaceUserId: string } }) => m.links.get(where.surfaceUserId) ?? null);
  m.profile.mockReset().mockImplementation(async (id: string) => ({
    id, email: `${id}@x.io`, name: "Ada", spacesOrgMemberId: null, workspaceId: "ws1", spacesOrgId: null, workspaceStatus: null,
  }));
});
afterEach(() => { vi.runAllTimers(); vi.useRealTimers(); });

describe("linkedClawUserId", () => {
  it("finds a user by their link in the workspace, not by a bare user id", async () => {
    m.users.set("old-1", { id: "old-1" });
    expect(await resolveClawUserIdForSpacesIdentity("old-1", "ws1")).toBe("old-1");
    expect(await linkedClawUserId("old-1", "ws1")).toBeUndefined();
    m.links.set("old-1", { userId: "claw-1", orgId: "org-1" });
    expect(await linkedClawUserId("old-1", "ws1")).toBe("claw-1");
    expect(m.findLink.mock.calls.at(-1)![0].where).toMatchObject({ surfaceWorkspaceId: "ws1", status: "ACTIVE" });
  });
});

describe("ensureUserExists at sign-in", () => {
  it("links a new user in their workspace's org, then never asks Spaces again", async () => {
    expect(await signIn("new-1")).toBe(true);
    expect(m.links.get("new-1")).toMatchObject({ orgId: "org-1" });
    expect(await resolveClawUserIdForSpacesIdentity("new-1", "ws1")).toBe(m.links.get("new-1")!.userId);
    expect(await signIn("new-1")).toBe(true);
    expect(m.profile).toHaveBeenCalledTimes(1);
    expect(m.profile).toHaveBeenCalledWith("new-1", "require-auth", { signedInTo: "ws1" });
    // The link is looked up with its workspace, which the table is indexed by, and only a live one counts.
    expect(m.findLink.mock.calls[0]![0].where).toEqual({ surfaceId: "spaces", surfaceWorkspaceId: "ws1", surfaceUserId: "new-1", status: "ACTIVE", userId: { not: null } });
  });

  it("asks once for a page's parallel calls", async () => {
    expect(await Promise.all([signIn("new-2"), signIn("new-2"), signIn("new-2")])).toEqual([true, true, true]);
    expect(m.profile).toHaveBeenCalledTimes(1);
    expect(m.users.size).toBe(1);
  });

  it("waits a little before asking again about a user it could not link", async () => {
    m.profile.mockResolvedValueOnce(null);
    expect(await signIn("new-3")).toBe(false);
    expect(await signIn("new-3")).toBe(false);
    expect(m.profile).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(29_000);
    expect(await signIn("new-3")).toBe(false);
    expect(m.profile).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect(await signIn("new-3")).toBe(true);
  });

  it("throws when Spaces could not be asked, and asks again after a shorter wait", async () => {
    m.profile.mockRejectedValueOnce(new Error("timeout"));
    await expect(signIn("new-7")).rejects.toThrow("timeout");
    await expect(signIn("new-7")).rejects.toThrow("timeout");
    expect(m.profile).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5_000);
    expect(await signIn("new-7")).toBe(true);
  });

  it("an old Claw user whose profile Spaces doesn't have is not linked by a sign-in", async () => {
    m.users.set("old-1", { id: "old-1" });
    m.profile.mockResolvedValue(null);
    expect(await signIn("old-1")).toBe(false);
    expect(await ensureUserExists("old-1", "scheduled-job")).toBe(true);
  });

  it("puts nobody in the default org, nor in one that is not active", async () => {
    m.stored = { kind: "unmapped" };
    expect(await signIn("new-4")).toBe(false);
    m.stored = { kind: "active", orgId: "org-1" };
    m.orgActive = false;
    expect(await signIn("new-5")).toBe(false);
    expect(m.users.size).toBe(0);
  });

  it("adds nobody from an unmapped workspace, whichever agent they came through", async () => {
    m.stored = { kind: "unmapped" };
    expect(await ensureUserExists("new-12", "webhook", "org-1", { clawAgentId: "a1", workspaceId: "ws1" })).toBe(false);
    expect(m.users.size).toBe(0);
  });

  describe("with what Spaces says about the workspace", () => {
    const say = (workspaceStatus: string) => m.profile.mockImplementation(async (id: string) => ({
      id, email: `${id}@x.io`, name: "Ada", spacesOrgMemberId: null, workspaceId: "ws1", spacesOrgId: "so1", workspaceStatus, spacesOrgName: "Acme",
    }));

    it("takes the stored mapping of an active workspace as it is", async () => {
      say("ACTIVE");
      expect(await signIn("new-8")).toBe(true);
      expect(m.facts).toEqual([undefined]);
    });

    it("registers a workspace that has none yet", async () => {
      say("ACTIVE");
      m.stored = { kind: "unmapped" };
      m.registered = { kind: "active", orgId: "org-2" };
      expect(await signIn("new-9")).toBe(true);
      expect(m.links.get("new-9")).toMatchObject({ orgId: "org-2" });
      expect(m.facts.at(-1)).toEqual({ spacesOrgId: "so1", status: "ACTIVE", spacesOrgName: "Acme" });
    });

    it("links nobody in a workspace Spaces switched off, whatever is stored", async () => {
      say("SUSPENDED");
      m.registered = { kind: "inactive" };
      expect(await signIn("new-10")).toBe(false);
      expect(m.facts).toEqual([{ spacesOrgId: "so1", status: "SUSPENDED", spacesOrgName: "Acme" }]);
    });
  });

  it("a Spaces user already linked to someone else is not linked, and waits", async () => {
    m.taken = { userId: "claw-other", orgId: "org-1" };
    expect(await signIn("new-11")).toBe(false);
    expect(await signIn("new-11")).toBe(false);
    expect(m.profile).toHaveBeenCalledTimes(1);
    // Through an agent, the Claw user being there is enough, as before.
    expect(await ensureUserExists("new-11", "webhook", undefined, { clawAgentId: "a1", workspaceId: "ws1" })).toBe(true);
  });

  it("without a source, asks as nobody and links nobody", async () => {
    m.profile.mockResolvedValue(null);
    expect(await ensureUserExists("new-6", "scheduled-job")).toBe(false);
    expect(m.profile).toHaveBeenCalledWith("new-6", "scheduled-job", undefined);
  });
});
