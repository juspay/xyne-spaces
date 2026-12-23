import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Link = { userId: string; orgId: string };
const m = vi.hoisted(() => ({
  links: new Map<string, { userId: string; orgId: string }>(),
  users: new Map<string, { id: string }>(),
  mapping: { kind: "active", orgId: "org-1" } as { kind: string; orgId?: string },
  facts: [] as unknown[],
  profile: vi.fn(),
}));

vi.mock("./spaces-db.js", () => ({ getSpacesUserById: m.profile }));
vi.mock("./identity-resolution.js", () => ({ resolveSurfacePerson: vi.fn(async () => ({ kind: "create" })) }));
vi.mock("./spaces-mapping.js", () => ({
  resolveWorkspaceOrg: vi.fn(async (_ws: string, facts: unknown) => { m.facts.push(facts); return m.mapping; }),
}));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../db.js", () => ({
  prisma: {
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => m.users.get(where.id) ?? null),
      create: vi.fn(async ({ data }: { data: { id: string } }) => { m.users.set(data.id, data); return data; }),
    },
    organization: { findFirst: vi.fn(async () => ({ id: "default-org" })) },
    orgMember: { upsert: vi.fn(async () => ({})) },
    surface: { findUnique: vi.fn(async () => ({ id: "spaces", key: "spaces" })) },
    userSurfaceIdentity: {
      findFirst: vi.fn(async ({ where }: { where: { surfaceUserId: string } }) => m.links.get(where.surfaceUserId) ?? null),
      findUnique: vi.fn(async () => null),
      upsert: vi.fn(async ({ create }: { create: Link & { surfaceUserId: string } }) => { m.links.set(create.surfaceUserId, create); return create; }),
    },
  },
}));

import { ensureUserExists, resolveClawUserIdForSpacesIdentity } from "./users-jit.js";

const signIn = (id: string) => ensureUserExists(id, "require-auth", undefined, "sign-in");

beforeEach(() => {
  vi.useFakeTimers();
  m.links.clear();
  m.users.clear();
  m.facts = [];
  m.mapping = { kind: "active", orgId: "org-1" };
  m.profile.mockReset().mockImplementation(async (id: string) => ({
    id, email: `${id}@x.io`, name: "Ada", spacesOrgMemberId: null, workspaceId: "ws1", spacesOrgId: null, workspaceStatus: null,
  }));
});
afterEach(() => { vi.runAllTimers(); vi.useRealTimers(); });

describe("ensureUserExists at sign-in", () => {
  it("links a new user in their workspace's org, then never asks Spaces again", async () => {
    expect(await signIn("new-1")).toBe(true);
    expect(m.links.get("new-1")).toMatchObject({ orgId: "org-1" });
    expect(await resolveClawUserIdForSpacesIdentity("new-1", "ws1")).toBe(m.links.get("new-1")!.userId);
    expect(await signIn("new-1")).toBe(true);
    expect(m.profile).toHaveBeenCalledTimes(1);
    expect(m.profile).toHaveBeenCalledWith("new-1", "require-auth", "sign-in");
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
    vi.advanceTimersByTime(30_000);
    expect(await signIn("new-3")).toBe(true);
  });

  it("puts nobody in the default org: an unmapped or inactive workspace links no one", async () => {
    m.mapping = { kind: "unmapped" };
    expect(await signIn("new-4")).toBe(false);
    m.mapping = { kind: "inactive" };
    expect(await signIn("new-5")).toBe(false);
    expect(m.users.size).toBe(0);
    expect(m.facts).toEqual([undefined, undefined]);
  });

  it("without a source, asks as nobody and links nobody", async () => {
    m.profile.mockResolvedValue(null);
    expect(await ensureUserExists("new-6", "scheduled-job")).toBe(false);
    expect(m.profile).toHaveBeenCalledWith("new-6", "scheduled-job", undefined);
  });
});
