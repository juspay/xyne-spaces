import { beforeEach, expect, it, vi } from "vitest";

/** A new org's default agents are the default org's global ones, with their global skills. */
const db = vi.hoisted(() => ({
  agent: { findMany: vi.fn(async () => []), findFirst: vi.fn(async (): Promise<unknown> => null), upsert: vi.fn() },
}));
const defaultOrg = vi.hoisted(() => vi.fn(async (): Promise<string | null> => "org-default"));
vi.mock("../db.js", () => ({ prisma: db }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("./users-jit.js", () => ({ getDefaultOrgId: defaultOrg }));

const { provisionDefaultAgents } = await import("./provision-org-agents.js");
beforeEach(() => vi.clearAllMocks());

it("reads the default org's global agents and skills", async () => {
  await provisionDefaultAgents("org-new");
  expect(db.agent.findFirst).toHaveBeenCalledTimes(3);
  for (const [query] of db.agent.findFirst.mock.calls as unknown as Array<[{ where: object; include: { skills: { where: object } } }]>) {
    expect(query.where).toMatchObject({ orgId: "org-default", scope: "global" });
    expect(query.include.skills.where).toEqual({ skill: { scope: "global" } });
  }
  expect(db.agent.upsert).not.toHaveBeenCalled();
});

it.each([null, "org-new"])("copies nothing when the default org is %s", async (id) => {
  defaultOrg.mockResolvedValueOnce(id);
  await provisionDefaultAgents("org-new");
  expect(db.agent.findFirst).not.toHaveBeenCalled();
});

it("copies an agent's config, without a sandbox profile the new org doesn't have", async () => {
  db.agent.findFirst.mockResolvedValueOnce({ slug: "ask-ai", config: { model: "m", sandboxRepo: "xyne-spaces" }, skills: [], tools: [] });
  db.agent.upsert.mockResolvedValueOnce({ id: "agent-new", systemPrompt: "stored" });
  await provisionDefaultAgents("org-new");
  const { create } = db.agent.upsert.mock.calls[0]?.[0] as { create: { config: unknown } };
  expect(create.config).toEqual({ model: "m" });
});
