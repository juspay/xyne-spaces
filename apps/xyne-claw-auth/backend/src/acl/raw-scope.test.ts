import { describe, expect, it, vi } from "vitest";

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

const { addGrant, runAs } = await import("./principal.js");
type Principal = import("./principal.js").Principal;
const { rawScope } = await import("./raw-scope.js");

const person: Principal = { kind: "user", userId: "a", ids: ["a", "a-spaces"], orgId: "org-1" };
const agentRun: Principal = { kind: "run", userId: "agent", ids: ["agent"], orgId: "org-1", sessionId: "s", agentSlug: "helper" };
const render = async (p: Principal, grant?: Record<string, unknown>, alias?: string) =>
  runAs(p, async () => {
    if (grant) addGrant("AgentRun", grant, { read: true });
    const sql = rawScope("AgentRun", alias);
    return { text: sql.text.replace(/\s+/g, " "), values: sql.values };
  });

describe("rawScope", () => {
  it("a person: their ids AND their org", async () => {
    expect(await render(person)).toEqual({ text: '("userId" = ANY($1::text[]) AND "orgId" = $2)', values: [["a", "a-spaces"], "org-1"] });
  });

  it("uses the column a field is mapped to", () => {
    expect(runAs(person, () => rawScope("GatewayServiceRequest", "g").text)).toBe('(g."org_id" = $1)');
  });

  it("a field of a parent: the parent's row is in scope, at any depth", () => {
    const text = (model: Parameters<typeof rawScope>[0], alias?: string) => runAs(person, () => rawScope(model, alias)).text.replace(/\s+/g, " ");
    expect(text("AgentSkill", "s")).toBe('(EXISTS (SELECT 1 FROM "agents" acl_p0 WHERE acl_p0."id" = s."agentId" AND acl_p0."orgId" = $1))');
    expect(text("OpenLoop")).toBe('("userId" = ANY($1::text[]) AND EXISTS (SELECT 1 FROM "users" acl_p0 WHERE acl_p0."id" = "open_loops"."userId" AND acl_p0."orgId" = $2))');
    expect(text("EvalVerdict", "v")).toBe(
      '(EXISTS (SELECT 1 FROM "eval_generated_turns" acl_p0 WHERE acl_p0."id" = v."turnResultId" AND EXISTS (SELECT 1 FROM "eval_generations" acl_p1 WHERE acl_p1."id" = acl_p0."runId" AND acl_p1."orgId" = $1)))',
    );
  });

  it("an agent's own run: only that agent's rows", async () => {
    expect(await render(agentRun, undefined, "r")).toEqual({
      text: '(r."userId" = ANY($1::text[]) AND r."orgId" = $2 AND r."agentSlug" = $3)', values: [["agent"], "org-1", "helper"],
    });
  });

  it("a grant is OR'd to the person's own rows, its fields AND'd together", async () => {
    expect(await render(person, { orgId: "org-1", conversationId: "c", usedUserToken: false, sessionId: { in: ["s1"] } })).toEqual({
      text: '(("userId" = ANY($1::text[]) AND "orgId" = $2) OR ("orgId" = $3 AND "conversationId" = $4 AND "usedUserToken" = $5 AND "sessionId" = ANY($6::text[])))',
      values: [["a", "a-spaces"], "org-1", "org-1", "c", false, ["s1"]],
    });
  });

  it("every grant counts, not only the first", async () => {
    const text = await runAs(person, async () => {
      addGrant("AgentRun", { orgId: "org-1", conversationId: "c1" }, { read: true });
      addGrant("AgentRun", { orgId: "org-1", conversationId: "c2" }, { read: true });
      return rawScope("AgentRun").values;
    });
    expect(text).toEqual([["a", "a-spaces"], "org-1", "org-1", "c1", "org-1", "c2"]);
  });

  it("an agent's own run that names no agent: no rows", async () => {
    expect((await render({ ...agentRun, agentSlug: undefined } as Principal)).text).toBe('("userId" = ANY($1::text[]) AND "orgId" = $2 AND FALSE)');
  });

  it("no org: no rows", async () => {
    expect((await render({ ...person, orgId: undefined } as Principal)).text).toContain("FALSE");
  });

  it("a listed service sees all; an unlisted one, no principal, or a grant it can't express is refused", async () => {
    expect((await render({ kind: "service", name: "scheduler" })).text).toBe("TRUE");
    await expect(render({ kind: "service", name: "slack-ingress" })).rejects.toThrow(/not open to the slack-ingress/);
    expect(() => rawScope("AgentRun")).toThrow(/no principal/);
    await expect(render(person, { startedAt: { gte: new Date() } })).rejects.toThrow(/can't be expressed/);
  });
});
