/** A create whose prompt can't be stored leaves nothing behind, so its approval can be tried again. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ rows: new Set<string>(), storeText: vi.fn(), use: vi.fn(), deleteTexts: vi.fn(async () => undefined) }));

vi.mock("../db.js", () => ({ prisma: { user: { findUnique: async () => ({ orgId: "org-1" }) }, subagentDefinition: { delete: async () => m.rows.clear() } } }));
vi.mock("../config.js", () => ({ CONFIG: {} }));
vi.mock("../repositories/index.js", () => {
  const rows = {
    findBySlug: async (slug: string) => (m.rows.has(slug) ? { id: "row-1" } : null),
    findByName: async (name: string) => (m.rows.has(name) ? { id: "row-1" } : null),
    create: async (row: { slug?: string; name: string }) => (m.rows.add(row.slug ?? row.name), { id: "row-1" }),
    delete: async (key: string) => m.rows.delete(key),
    createAndActivatePromptVersion: m.use,
    update: m.use,
  };
  return { agentRepository: rows, subagentDefinitionRepository: rows };
});
vi.mock("../routes/tools.js", () => ({ buildAvailableToolsCatalog: async () => ({ subagents: [], integrations: [], customGroups: [] }) }));
vi.mock("./audit.js", () => ({ writeAuditLog: vi.fn(async () => undefined) }));
vi.mock("./data-plane.js", async () => {
  const { z } = await import("zod");
  return { TextBox: z.any(), DataPlaneError: class extends Error {}, storeText: m.storeText, deleteTexts: m.deleteTexts, isPersonsText: () => false };
});

const { applyAgentToolAction } = await import("./agent-tools-apply.js");
const params = { slug: "triage", name: "triage", description: "Sorts", systemPrompt: "Be brief.", paramDescription: "What to sort" };

beforeEach(() => {
  vi.clearAllMocks();
  m.rows.clear();
  m.storeText.mockResolvedValue({ id: "t_1", marker: "m", changed: true });
  m.use.mockResolvedValue({});
});

describe.each(["create-agent", "create-subagent"])("%s", (tool) => {
  const apply = () => applyAgentToolAction(tool, params, "user-1");

  it("can be tried again after its prompt couldn't be stored", async () => {
    m.storeText.mockRejectedValueOnce(new Error("down"));
    expect(await apply()).toMatchObject({ ok: false });
    expect(m.rows.size).toBe(0);
    expect(m.deleteTexts).not.toHaveBeenCalled();
    expect(await apply()).toMatchObject({ ok: true });
    expect(m.rows).toEqual(new Set(["triage"]));
  });

  it("can be tried again after its prompt couldn't be put on the row, without that text", async () => {
    m.use.mockRejectedValueOnce(new Error("down"));
    expect(await apply()).toMatchObject({ ok: false });
    expect(m.rows.size).toBe(0);
    expect(m.deleteTexts).toHaveBeenCalledWith({ orgId: "org-1", userId: "user-1" }, ["t_1"]);
    expect(await apply()).toMatchObject({ ok: true });
  });
});
