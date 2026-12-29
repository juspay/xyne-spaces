import { expect, it, vi } from "vitest";

/** Rows created through the repositories and helpers that name their org, against the real backstop. */
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

const { memoryDb } = await import("./memory-db.testkit.js");
const db = memoryDb({}, { AgentWidgetBinding: [["orgId", "kind", "screenId"]] });
vi.mock("../db.js", () => ({ prisma: db.client }));

const { runAs } = await import("./principal.js");
const { skillRepository } = await import("../repositories/skillRepository.js");
const { subagentDefinitionRepository } = await import("../repositories/subagentDefinitionRepository.js");
const { findPlanBindingByMessageId, upsertPlanBinding, upsertWidgetBinding } = await import("../lib/agent-widget-binding.js");

const as = <T>(n: number, fn: () => Promise<T>): Promise<T> => runAs({ kind: "user", userId: `u${n}`, ids: [`u${n}`], orgId: `org-${n}` }, fn);
const org = (n: number) => ({ org: { connect: { id: `org-${n}` } } });

it("a person creates skills and subagents in their own org only", async () => {
  const skill = (n: number) => ({ slug: "s", name: "S", content: "x", ...org(n) });
  const subagent = (n: number) => ({ name: "n", ...org(n) }) as unknown as Parameters<typeof subagentDefinitionRepository.create>[0];
  await as(1, () => skillRepository.create(skill(1)));
  await as(1, () => subagentDefinitionRepository.create(subagent(1)));
  await expect(as(1, () => skillRepository.create(skill(2)))).rejects.toThrow(/acting org/);
  await expect(as(1, () => subagentDefinitionRepository.create(subagent(2)))).rejects.toThrow(/acting org/);
});

it("two orgs keep a card each for the same widget", async () => {
  const card = (n: number, status: string) => ({
    orgId: `org-${n}`, kind: "pr" as const, screenId: "agent-pr-github-12", conversationId: `c${n}`, channelId: "ch",
    spacesAppId: "app", spacesAppUserId: "bot", status,
  });
  await as(1, () => upsertWidgetBinding(card(1, "created")));
  await as(2, () => upsertWidgetBinding(card(2, "created")));
  await as(1, () => upsertWidgetBinding(card(1, "merged")));
  expect(db.tables["AgentWidgetBinding"]!.map((r) => [r["orgId"], r["status"]])).toEqual([["org-1", "merged"], ["org-2", "created"]]);
});

it("finds a plan card by its message, in the person's org", async () => {
  await as(1, () => upsertPlanBinding({
    orgId: "org-1", conversationId: "c", channelId: "ch", messageId: "m1", spacesAppId: "app", spacesAppUserId: "bot", agentSlug: "a",
    data: { todos: [{ id: "1", title: "t" }], ownerUserId: "u1" },
  }));
  expect(await as(1, () => findPlanBindingByMessageId("m1"))).toMatchObject({ messageId: "m1" });
  expect(await as(2, () => findPlanBindingByMessageId("m1"))).toBeNull();
});
