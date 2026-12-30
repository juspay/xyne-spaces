import type { Request } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * artifact-app.view for a WORKSPACE-published app: a user sees it in the workspace Spaces verified
 * for the request; a run only in the workspace recorded when it started (its token's `ws`), never
 * its person's current one, and not at all without one.
 */

const state = vi.hoisted(() => ({ apps: [] as Array<Record<string, unknown>>, currentWorkspace: null as string | null, memberOf: [] as string[] }));

vi.mock("../../db.js", () => ({
  prisma: {
    artifactApp: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => state.apps.find((a) => a["id"] === where.id) ?? null),
    },
  },
}));
vi.mock("../../lib/spaces-db.js", () => ({
  // A named workspace: whether they are in it. None named: the one they have open.
  getWorkspaceIdForUser: vi.fn(async (_u: string, _c: string, named?: string) => (named ? (state.memberOf.includes(named) ? named : null) : state.currentWorkspace)),
  requestWorkspaceHint: vi.fn(() => undefined),
}));

const { own, view } = await import("./artifact-app.js");
const { runPrincipal } = await import("../identity.js");
type Principal = import("../principal.js").Principal;

const req = {} as Request;
const user: Principal = { kind: "user", userId: "u-b", ids: ["u-b"], orgId: "org-1" };
const run = (workspaceId?: string): Principal => ({
  kind: "run", userId: "u-b", ids: ["u-b"], orgId: "org-1", sessionId: "s-1", agentSlug: "helper", ...(workspaceId ? { workspaceId } : {}),
});

beforeEach(() => {
  state.apps = [
    { id: "app-ws1", ownerUserId: "u-a", workspaceId: "ws-1", visibility: "WORKSPACE" },
    { id: "app-ws2", ownerUserId: "u-a", workspaceId: "ws-2", visibility: "WORKSPACE" },
  ];
  state.currentWorkspace = "ws-2";
});

describe("an app's owner", () => {
  const owner: Principal = { kind: "user", userId: "u-a", ids: ["u-a"], orgId: "org-1" };

  it("has it while they are in its workspace, whichever one they have open", async () => {
    state.memberOf = ["ws-1"];
    expect([await own(owner, "app-ws1"), await view(owner, "app-ws1", req)]).toEqual([true, true]);
    expect(await own(user, "app-ws1")).toBe(false);
  });

  it("loses it, published or not, once they left that workspace", async () => {
    state.memberOf = ["ws-2"];
    state.apps.push({ id: "app-private", ownerUserId: "u-a", workspaceId: "ws-1", visibility: "PRIVATE" });
    for (const id of ["app-ws1", "app-private"]) expect([await own(owner, id), await view(owner, id, req)]).toEqual([false, false]);
  });
});

describe("artifact-app.view of a WORKSPACE app", () => {
  it("a user: the workspace they act in now", async () => {
    expect(await view(user, "app-ws2", req)).toBe(true);
    expect(await view(user, "app-ws1", req)).toBe(false);
  });

  it("a run whose person switched workspace mid-run still sees only its recorded workspace's app", async () => {
    // The person now acts in ws-2; the run started in ws-1.
    expect(await view(run("ws-1"), "app-ws1", req)).toBe(true);
    expect(await view(run("ws-1"), "app-ws2", req)).toBe(false);
  });

  it("a run with no recorded workspace is refused", async () => {
    expect(await view(run(), "app-ws1", req)).toBe(false);
    expect(await view(run(), "app-ws2", req)).toBe(false);
  });

  it("the run's workspace comes from its token (start-run records it there)", async () => {
    const p = await runPrincipal({ v: 1, sid: "s-1", uid: "agent", aslug: "helper", ws: "ws-1", iat: 0, exp: 0 });
    expect(p).toMatchObject({ kind: "run", workspaceId: "ws-1" });
  });
});
