/**
 * The org a principal gets (identity.ts): the person's or agent's own, only while it is ACTIVE and,
 * for a person, while they are a current member. Otherwise none, so nothing it owns is reachable.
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
    OrgMember: [{ id: "m1", userId: "u1", orgId: "org-1", leftAt: null }],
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

describe("a person's membership", () => {
  const orgsOfU1 = async () => [
    await activeOrgOfUser("u1"),
    ...(await Promise.all([userPrincipal("u1", undefined), userPrincipal("u1", "org-1"), runPrincipal(token("u1") as never), storedRunPrincipal("s-person")]))
      .map((p) => (p as { orgId?: string }).orgId),
  ];
  beforeEach(() => orgIs("ACTIVE"));

  it("gives no org once they left, also to a caller that names the org, and gives it back when they rejoin", async () => {
    const [member] = state.tables["OrgMember"]!;
    member!["leftAt"] = new Date();
    state.tables["OrgMember"]!.push({ id: "m9", userId: "u9", orgId: "org-1", leftAt: null }); // someone else still is
    expect(await orgsOfU1()).toEqual([undefined, undefined, undefined, undefined, undefined]);
    // Their agents keep running as themselves.
    expect(await runPrincipal(token("agent") as never)).toMatchObject({ orgId: "org-1" });
    member!["leftAt"] = null;
    expect(await orgsOfU1()).toEqual(["org-1", "org-1", "org-1", "org-1", "org-1"]);
  });

  it("gives no org to a person with no membership row, or with one in another org only", async () => {
    state.tables["OrgMember"] = [];
    expect(await activeOrgOfUser("u1")).toBeUndefined();
    state.tables["Organization"]!.push({ id: "org-2", status: "ACTIVE" });
    state.tables["OrgMember"] = [{ id: "m2", userId: "u1", orgId: "org-2", leftAt: null }];
    expect(await activeOrgOfUser("u1")).toBeUndefined();
    expect(await userPrincipal("u1", "org-2")).toMatchObject({ orgId: undefined });
  });

  it("is their own org's only, for a person in more than one org", async () => {
    state.tables["Organization"]!.push({ id: "org-2", status: "ACTIVE" });
    state.tables["OrgMember"]!.push({ id: "m2", userId: "u1", orgId: "org-2", leftAt: null });
    expect(await userPrincipal("u1", undefined)).toMatchObject({ orgId: "org-1" });
    expect(await userPrincipal("u1", "org-2")).toMatchObject({ orgId: undefined });
  });
});
