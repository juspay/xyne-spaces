import type { Request } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * artifact-app.view for a WORKSPACE-published app: a user sees it in the workspace Spaces verified
 * for the request; a run only in the workspace recorded when it started (its token's `ws`), never
 * its person's current one, and not at all without one.
 */

const state = vi.hoisted(() => ({ apps: [] as Array<Record<string, unknown>>, currentWorkspace: null as string | null }));

vi.mock("../../db.js", () => ({
  prisma: {
    artifactApp: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => state.apps.find((a) => a["id"] === where.id) ?? null),
    },
  },
}));
vi.mock("../../lib/spaces-db.js", () => ({
  getWorkspaceIdForUser: vi.fn(async () => state.currentWorkspace),
  requestWorkspaceHint: vi.fn(() => undefined),
}));

const { view } = await import("./artifact-app.js");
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
