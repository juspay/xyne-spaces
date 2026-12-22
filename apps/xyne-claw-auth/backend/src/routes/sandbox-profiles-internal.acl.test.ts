/**
 * Spaces relays sandbox profile changes for a named actor; claw-auth itself requires that actor to
 * be an org admin, and changes only their own org. A: admin of org-1; B: member of org-1; C: admin of org-2.
 */
import type { NextFunction, Request, Response } from "express";
import { DEFAULT_REPO_CONFIGS } from "xyne-claw-shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  people: { "spaces-a": { userId: "user-a", orgId: "org-1" }, "spaces-b": { userId: "user-b", orgId: "org-1" }, "spaces-c": { userId: "user-c", orgId: "org-2" } } as Record<string, { userId: string; orgId: string }>,
  admins: new Set(["user-a:org-1", "user-c:org-2"]),
  find: vi.fn(),
  remove: vi.fn(),
  setEnabled: vi.fn(),
  upsert: vi.fn(),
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
vi.mock("../repositories/index.js", () => ({
  sandboxRepoConfigRepository: {
    find: m.find,
    delete: vi.fn(async (...args: unknown[]) => {
      const { currentPrincipal } = await import("../acl/principal.js");
      m.actingAs.push(currentPrincipal());
      return m.remove(...args);
    }),
    setEnabled: m.setEnabled,
    upsert: m.upsert,
  },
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
  m.find.mockImplementation(async (orgId: string, key: string) => ({ orgId, key, workspaceId: null, enabled: true, config: {} }));
});

describe("sandbox profile changes need an org admin, in claw-auth", () => {
  it("lets an org admin reset their org's built-in, acting as themselves", async () => {
    expect((await call("post", "/:key/reset", { actorUserId: "spaces-a", workspaceId: "ws-1" })).status).toBe(200);
    expect(m.remove).toHaveBeenCalledWith("org-1", builtIn);
    expect(m.actingAs).toEqual([expect.objectContaining({ kind: "user", userId: "user-a", orgId: "org-1" })]);
  });

  it("refuses a member who is not an admin, for every change, and changes nothing", async () => {
    const actor = { actorUserId: "spaces-b", workspaceId: "ws-1" };
    expect((await call("post", "/:key/reset", actor)).status).toBe(404);
    expect((await call("post", "/:key/enabled", { ...actor, enabled: false })).status).toBe(404);
    expect((await call("put", "/:key", { ...actor, config: {} })).status).toBe(404);
    expect(m.find).not.toHaveBeenCalled();
    expect(m.remove).not.toHaveBeenCalled();
    expect(m.setEnabled).not.toHaveBeenCalled();
    expect(m.upsert).not.toHaveBeenCalled();
  });

  it("keeps another org's admin to their own org", async () => {
    expect((await call("post", "/:key/enabled", { actorUserId: "spaces-c", workspaceId: "ws-1", enabled: false })).status).toBe(200);
    expect(m.find).toHaveBeenCalledWith("org-2", builtIn);
    expect(m.setEnabled).toHaveBeenCalledWith("org-2", builtIn, false, "spaces-c");
  });

  it("refuses an actor claw-auth doesn't know, and a change with no actor", async () => {
    expect((await call("post", "/:key/reset", { actorUserId: "spaces-x" })).status).toBe(404);
    expect((await call("post", "/:key/reset", {})).status).toBe(400);
    expect(m.remove).not.toHaveBeenCalled();
  });
});
