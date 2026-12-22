/**
 * rawScope() against a real Postgres. For every table with a rule, the raw filter must be valid SQL and
 * count what Prisma's own rules count; only agent_runs has rows here, so that is the one table whose
 * rows are compared. The callers are people and an agent's own run. CI has no Postgres, so this runs
 * by hand on a throwaway database that has claw-auth's schema (its rows stay there):
 *   ACL_TEST_DATABASE_URL=postgresql://user@127.0.0.1:PORT/db npx vitest run src/acl/raw-scope.integration.test.ts
 * Skipped without it.
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const DB_URL = process.env["ACL_TEST_DATABASE_URL"];
if (DB_URL) process.env["DATABASE_URL"] = DB_URL;
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

const { MODEL_RULES } = await import("./models.js");
const { addGrant, runAs } = await import("./principal.js");
const { rawScope } = await import("./raw-scope.js");
type Principal = import("./principal.js").Principal;

const t = randomUUID().slice(0, 8);
const [org1, org2, a, b, c] = ["org1", "org2", "a", "b", "c"].map((n) => `${t}-${n}`) as [string, string, string, string, string];
const person = (userId: string, orgId: string): Principal => ({ kind: "user", userId, ids: [userId], orgId });
const agentRun = (agentSlug: string, orgId = org1): Principal => ({ kind: "run", userId: "agent", ids: ["agent"], orgId, sessionId: "s", agentSlug });
const callers: Array<[string, Principal]> = [
  ["A, in org 1", person(a, org1)],
  ["B, in org 1", person(b, org1)],
  ["C, in org 2", person(c, org2)],
  ["an agent's own run", agentRun("helper")],
];

describe.skipIf(!DB_URL)("rawScope on a real Postgres", () => {
  let prisma: typeof import("../db.js").prisma;
  let sql: typeof import("../lib/metrics-sql.js").runAnalytics;
  const tableOf = new Map(Prisma.dmmf.datamodel.models.map((m) => [m.name, m.dbName ?? m.name]));
  const raw = async (model: string) => {
    const table = Prisma.raw(`"${tableOf.get(model)}"`);
    const [row] = await sql<{ n: number }>(Prisma.sql`SELECT count(*)::int AS n FROM ${table} r WHERE ${rawScope(model, "r")}`);
    return row!.n;
  };
  const viaPrisma = (model: string) =>
    (prisma as unknown as Record<string, { count(): Promise<number> }>)[model[0]!.toLowerCase() + model.slice(1)]!.count();
  const runs = async () => {
    const rows = await sql<{ sessionId: string }>(Prisma.sql`SELECT "sessionId" FROM agent_runs WHERE ${rawScope("AgentRun")} ORDER BY 1`);
    return rows.map((r) => r.sessionId).filter((id) => id.startsWith(t)).map((id) => id.slice(t.length + 1));
  };

  beforeAll(async () => {
    ({ prisma } = await import("../db.js"));
    ({ runAnalytics: sql } = await import("../lib/metrics-sql.js"));
    const run = (name: string, as: Principal & { userId: string }, orgId: string, agentSlug = "helper", conversationId = `${t}-thread`) =>
      runAs(as, () =>
        prisma.agentRun.create({
          data: { sessionId: `${t}-${name}`, userId: as.userId, orgId, agentSlug, conversationId, triggerSource: "chat", task: "" },
        }),
      );
    const as = (p: Principal) => p as Principal & { userId: string };
    await run("a1", as(person(a, org1)), org1);
    await run("a2", as(person(a, org1)), org1, "other", `${t}-private`);
    await run("b1", as(person(b, org1)), org1);
    await run("c1", as(person(c, org2)), org2);
    // The same person and the same agent slug in the other org: neither may show up in org 1.
    await run("a-elsewhere", as(person(a, org2)), org2);
    await run("helper-elsewhere", as(agentRun("helper", org2)), org2);
    await run("agent-helper", as(agentRun("helper")), org1);
    await run("agent-other", as(agentRun("other")), org1, "other");
  });
  afterAll(() => prisma.$disconnect());

  it.each(callers)("%s counts the same rows of every table through raw SQL as through Prisma", async (_name, caller) => {
    await runAs(caller, async () => {
      for (const model of Object.keys(MODEL_RULES)) expect([model, await raw(model)]).toEqual([model, await viaPrisma(model)]);
    });
  });

  it("gives each caller only their own runs", async () => {
    const seen = await Promise.all(callers.map(([, caller]) => runAs(caller, runs)));
    expect(seen).toEqual([["a1", "a2"], ["b1"], ["c1"], ["agent-helper"]]);
  });

  it("adds exactly the rows a policy opened, for that request only", async () => {
    const opened = await runAs(person(b, org1), async () => {
      addGrant("AgentRun", { orgId: org1, conversationId: `${t}-thread`, agentSlug: "helper" }, { read: true });
      return runs();
    });
    expect(opened).toEqual(["a1", "agent-helper", "b1"]);
    expect(await runAs(person(b, org1), runs)).toEqual(["b1"]);
  });

  it("refuses a query nobody is acting for", async () => {
    await expect(raw("AgentRun")).rejects.toThrow("no principal");
  });
});
