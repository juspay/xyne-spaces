import { beforeEach, expect, it, vi } from "vitest";

/** A new org's default agents are the default org's global ones, with their global skills. */
const db = vi.hoisted(() => ({
  agent: { findMany: vi.fn(async () => []), findFirst: vi.fn(async (): Promise<unknown> => null), upsert: vi.fn(), update: vi.fn() },
}));
const defaultOrg = vi.hoisted(() => vi.fn(async (): Promise<string | null> => "org-default"));
const copy = vi.hoisted(() => vi.fn());
const activate = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => ({ prisma: db }));
vi.mock("./data-plane.js", async (original) => ({ ...(await original<object>()), copyStoredText: copy }));
vi.mock("../repositories/index.js", () => ({ agentRepository: { createAndActivatePromptVersion: activate } }));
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

it("goes on with the other agents when one fails, and finishes that one the next time", async () => {
  const text = (c: string) => `⟦text:t_${c.repeat(24)}⟧`;
  const rows = new Map<string, Record<string, unknown>>();
  const source = (slug: string) => ({ id: `src-${slug}`, orgId: "org-default", slug, name: slug, scope: "global", config: { planModePrompt: text("a") }, systemPrompt: text("b"), skills: [], tools: [] });
  db.agent.findFirst.mockImplementation((async ({ where }: { where: { slug: string } }) => source(where.slug)) as never);
  db.agent.findMany.mockImplementation((async () => [...rows.values()].filter((r) => r["systemPrompt"] !== "")) as never);
  db.agent.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => {
    const slug = create["slug"] as string;
    if (!rows.has(slug)) rows.set(slug, { ...create, id: `new-${slug}` });
    return structuredClone(rows.get(slug));
  });
  const save = async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => Object.assign([...rows.values()].find((r) => r["id"] === where.id)!, data);
  // The copy is made, and the connection is gone before its marker is saved.
  db.agent.update.mockImplementationOnce(async () => Promise.reject(new Error("down"))).mockImplementation(save);
  activate.mockImplementation(async ({ agentId, put }: { agentId: string; put: { marker: string } }) => save({ where: { id: agentId }, data: { systemPrompt: put.marker } }));
  copy.mockResolvedValue({ marker: text("c") });

  await provisionDefaultAgents("org-new");
  expect([...rows.values()].map((r) => r["systemPrompt"])).toEqual(["", text("c"), text("c")]);
  await provisionDefaultAgents("org-new");
  for (const row of rows.values()) expect(row).toMatchObject({ systemPrompt: text("c"), config: { planModePrompt: text("c"), revision: expect.any(String) } });
  expect(copy).toHaveBeenLastCalledWith("agent-prompt", { orgId: "org-default", agentId: "src-ask-ai" }, { orgId: "org-new", agentId: "new-ask-ai" }, "provision");
});
