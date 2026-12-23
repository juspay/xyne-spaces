/**
 * The org a principal gets (identity.ts): the person's or agent's own, only while it is ACTIVE. An
 * archived or deleted org gives none, so nothing it owns is reachable.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ tables: {} as Record<string, Array<Record<string, unknown>>> }));

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../lib/users-jit.js", () => ({ userIdAliasesFor: vi.fn(async (id: string) => [id]) }));
vi.mock("../db.js", async () => {
  const { memoryDb } = await import("./memory-db.testkit.js");
  const db = memoryDb(new Proxy({}, {
    get: (_t, model: string) => state.tables[model],
    set: (_t, model: string, rows) => { state.tables[model] = rows; return true; },
  }) as never);
  return { prisma: db.client };
});

const { activeOrgOfUser, runPrincipal, storedRunPrincipal, userPrincipal } = await import("./identity.js");
const token = (uid: string) => ({ v: 1, sid: "s-1", uid, aslug: "helper", appid: "app-1", iat: 0, exp: 0 });

function orgIs(status: string): void {
  const org = { id: "org-1", status };
  state.tables = {
    Organization: [org],
    User: [{ id: "u1", orgId: "org-1", org }],
    Agent: [{ id: "ag-1", slug: "helper", spacesAppId: "app-1", orgId: "org-1", org }],
    AgentRun: [
      { id: "r1", sessionId: "s-person", userId: "u1", orgId: "org-1", agentSlug: "helper", workspaceId: "ws-1" },
      { id: "r2", sessionId: "s-agent", userId: "agent", orgId: "org-1", agentSlug: "helper", workspaceId: null },
    ],
  };
}

describe("an ACTIVE org", () => {
  beforeEach(() => orgIs("ACTIVE"));

  it("is the org of its people, their runs and its agents' own runs", async () => {
    expect(await activeOrgOfUser("u1")).toBe("org-1");
    expect(await userPrincipal("u1", undefined)).toMatchObject({ kind: "user", orgId: "org-1" });
    expect(await runPrincipal(token("u1"))).toMatchObject({ kind: "run", userId: "u1", orgId: "org-1" });
    expect(await runPrincipal(token("agent"))).toMatchObject({ kind: "run", userId: "agent", orgId: "org-1" });
    expect(await storedRunPrincipal("s-person")).toMatchObject({ userId: "u1", orgId: "org-1", workspaceId: "ws-1" });
    expect(await storedRunPrincipal("s-agent")).toMatchObject({ userId: "agent", orgId: "org-1" });
  });
});

describe("a run's token names its org", () => {
  beforeEach(() => orgIs("ACTIVE"));

  it("gives the run that org, and none once its person or agent is in another", async () => {
    for (const uid of ["u1", "agent"]) {
      expect(await runPrincipal({ ...token(uid), org: "org-1" })).toMatchObject({ orgId: "org-1" });
      expect(await runPrincipal({ ...token(uid), org: "org-2" })).toMatchObject({ orgId: undefined });
    }
  });
});

describe.each(["ARCHIVED", "DELETED"])("an org that is %s", (status) => {
  beforeEach(() => orgIs(status));

  it("gives no one an org", async () => {
    expect(await activeOrgOfUser("u1")).toBeUndefined();
    expect(await userPrincipal("u1", undefined)).toMatchObject({ kind: "user", orgId: undefined });
    expect(await runPrincipal(token("u1"))).toMatchObject({ kind: "run", orgId: undefined });
    expect(await runPrincipal(token("agent"))).toMatchObject({ kind: "run", orgId: undefined });
    expect(await storedRunPrincipal("s-person")).toMatchObject({ kind: "run", orgId: undefined });
    expect(await storedRunPrincipal("s-agent")).toBeUndefined();
  });
});
