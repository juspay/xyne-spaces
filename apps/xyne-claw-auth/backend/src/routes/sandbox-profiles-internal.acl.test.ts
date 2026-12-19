/**
 * Spaces relays a sandbox profile's switch-off for a named actor (the only change it relays); claw-auth itself
 * requires that actor to be an org admin, and switches only in their own org. A: admin of org-1; B: member of
 * org-1; C: admin of org-2.
 */
import type { NextFunction, Request, Response } from "express";
import { DEFAULT_REPO_CONFIGS } from "xyne-claw-shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  people: { "spaces-a": { userId: "user-a", orgId: "org-1" }, "spaces-b": { userId: "user-b", orgId: "org-1" }, "spaces-c": { userId: "user-c", orgId: "org-2" } } as Record<string, { userId: string; orgId: string }>,
  admins: new Set(["user-a:org-1", "user-c:org-2"]),
  load: vi.fn(),
  switched: vi.fn(),
  actingAs: [] as unknown[],
}));

vi.mock("../db.js", () => ({
  prisma: {
    userSurfaceIdentity: { findFirst: vi.fn(async ({ where }: { where: { surfaceUserId: string } }) => m.people[where.surfaceUserId] ?? null) },
    // By the Claw id: the org of the identity that names it.
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const person = Object.values(m.people).find((p) => p.userId === where.id);
        return person ? { id: person.userId, orgId: person.orgId } : null;
      }),
    },
  },
}));
vi.mock("../middleware/agent-acl.js", () => ({
  isOrgAdmin: vi.fn(async (userId: string, orgId: string) => m.admins.has(`${userId}:${orgId}`)),
  isAgentAdmin: vi.fn(async () => false),
}));
vi.mock("../lib/users-jit.js", () => ({ userIdAliasesFor: vi.fn(async (id: string) => [id]) }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
// every profile row is the vault's (lib/sandbox-profile-store.ts): the org's rows, and the switch
vi.mock("../lib/sandbox-profile-store.js", async (original) => ({ ...((await original()) as Record<string, unknown>), loadProfiles: m.load }));
vi.mock("../lib/sandbox-repo-configs.js", async (original) => ({
  ...((await original()) as Record<string, unknown>),
  switchProfile: vi.fn(async (...args: unknown[]) => {
    const { currentPrincipal } = await import("../acl/principal.js");
    m.actingAs.push(currentPrincipal());
    return m.switched(...args);
  }),
}));

const { sandboxProfilesInternalRouter } = await import("./sandbox-profiles-internal.js");
const { runAs } = await import("../acl/principal.js");
const { servicePrincipal } = await import("../acl/identity.js");

type Handle = (req: Request, res: Response, next: NextFunction) => unknown;
const builtIn = Object.keys(DEFAULT_REPO_CONFIGS)[0]!;

/** One route's stack as Spaces' service call. */
function call(method: string, path: string, body: Record<string, unknown>) {
  const layer = (sandboxProfilesInternalRouter as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Handle }> } }> }).stack.find(
    (l) => l.route?.path === path && l.route.methods[method],
  )!;
  const handles = layer.route!.stack.map((l) => l.handle);
  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    let status = 200;
    const res = {
      status: (c: number) => ((status = c), res),
      json: (b: unknown) => (resolve({ status, body: b }), res),
    } as unknown as Response;
    const req = { method: method.toUpperCase(), headers: {}, query: {}, params: { key: builtIn }, body } as unknown as Request;
    const step = (i: number) => (err?: unknown) => {
      if (err) {
        const e = err as { status?: number };
        return e.status ? resolve({ status: e.status, body: undefined }) : reject(err);
      }
      Promise.resolve(handles[i]!(req, res, step(i + 1))).catch((e) => step(handles.length)(e));
    };
    runAs(servicePrincipal("xyne-spaces"), () => step(0)());
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.actingAs = [];
  m.load.mockImplementation(async () => ({ rows: [], environments: [] }));
  m.switched.mockImplementation(async ({ key, enabled }: { key: string; enabled: boolean }) => ({ key, enabled }));
});

describe("sandbox profile changes need an org admin, in claw-auth", () => {
  it("lets an org admin switch their org's built-in off, acting as themselves", async () => {
    expect((await call("post", "/:key/enabled", { actorUserId: "spaces-a", workspaceId: "ws-1", enabled: false })).status).toBe(200);
    expect(m.switched).toHaveBeenCalledWith({ actor: { org: "org-1", user: "spaces-a" }, key: builtIn, enabled: false, row: undefined });
    expect(m.actingAs).toEqual([expect.objectContaining({ kind: "user", userId: "user-a", orgId: "org-1" })]);
  });

  it("refuses a member who is not an admin, and changes nothing", async () => {
    expect((await call("post", "/:key/enabled", { actorUserId: "spaces-b", workspaceId: "ws-1", enabled: false })).status).toBe(404);
    expect(m.load).not.toHaveBeenCalled();
    expect(m.switched).not.toHaveBeenCalled();
  });

  it("keeps another org's admin to their own org", async () => {
    expect((await call("post", "/:key/enabled", { actorUserId: "spaces-c", workspaceId: "ws-1", enabled: false })).status).toBe(200);
    expect(m.load).toHaveBeenCalledWith("org-2");
    expect(m.switched).toHaveBeenCalledWith(expect.objectContaining({ actor: { org: "org-2", user: "spaces-c" }, key: builtIn, enabled: false }));
  });

  it("refuses an actor claw-auth doesn't know, and a change with no actor", async () => {
    expect((await call("post", "/:key/enabled", { actorUserId: "spaces-x", workspaceId: "ws-1", enabled: false })).status).toBe(404);
    expect((await call("post", "/:key/enabled", { workspaceId: "ws-1", enabled: false })).status).toBe(400);
    expect(m.switched).not.toHaveBeenCalled();
  });
});
