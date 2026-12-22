/** The failure curator's detection runs as the scheduler: its raw SQL reads only what that service's rules allow. */
import { describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => [] as string[]);
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
// Every call on the client is one of the detection's SQL queries: keep its text.
vi.mock("../db.js", () => ({
  prisma: new Proxy({}, { get: () => async (sql: { sql: string }) => { queries.push(sql.sql); return []; } }),
}));

const { runAs } = await import("../acl/principal.js");
const { servicePrincipal } = await import("../acl/identity.js");
const { selectNegativeSessions } = await import("./failure-curator-detection.js");

const window = { orgId: "org-1", agentSlug: "helper", since: new Date(0), now: new Date() };

describe("selectNegativeSessions", () => {
  it("reads agent_runs only, scoped on every alias; never chat messages, which the scheduler may not read", async () => {
    await runAs(servicePrincipal("scheduler"), () => selectNegativeSessions(window));
    expect(queries).toHaveLength(3);
    for (const q of queries) expect(q).not.toMatch(/chat_messages/);
    expect(queries[2]).toMatch(/JOIN "agent_runs" r2[\s\S]*r2\."orgId" = r\."orgId"/);
  });

  it("refuses with no principal, and for a service the runs aren't open to", async () => {
    await expect(selectNegativeSessions(window)).rejects.toThrow(/no principal/);
    await expect(runAs(servicePrincipal("slack-ingress"), () => selectNegativeSessions(window))).rejects.toThrow(/slack-ingress service/);
  });
});
