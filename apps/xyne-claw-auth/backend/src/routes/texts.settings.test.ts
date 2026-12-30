/** POST /texts/intake for the texts of an agent's config, a design system, a connector's review and a delegation request. */
import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  person: "user-1",
  canEdit: true,
  agentAdmin: false,
  orgAdmin: false,
  config: {} as Record<string, unknown>,
}));
const MARKER = `⟦text:t_${"a".repeat(24)}⟧`;

vi.mock("../acl/guard.js", () => ({ guard: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock("../middleware/agent-acl.js", async (original) => ({
  ...(await original<object>()),
  getRequesterId: () => m.person,
  getOrgId: () => "org-1",
  getAgentEditAccess: async (_user: string, slug: string) => (slug === "helper" ? { agent: { id: "agent-1", config: m.config, systemPrompt: "" }, canEdit: m.canEdit } : null),
  isAgentAdmin: async () => m.agentAdmin,
  isOrgAdmin: async () => m.orgAdmin,
}));
vi.mock("../middleware/pin-user-id-param.js", async (original) => ({ ...(await original<object>()), getRequesterAliases: () => [m.person] }));
vi.mock("../repositories/index.js", async (original) => ({ ...(await original<object>()), agentRepository: { findBySlug: async (slug: string) => (slug === "ledger" ? { id: "agent-2" } : null) } }));
vi.mock("../db.js", () => ({
  prisma: {
    designSystem: { findFirst: async ({ where }: { where: { id: string } }) => (where.id === "ds-1" ? { id: "ds-1", createdBy: "user-1", designMd: MARKER, tokensCss: "" } : null) },
    customConnector: { findFirst: async ({ where }: { where: { mcpServerId: string } }) => (where.mcpServerId === "srv-1" ? { mcpServerId: "srv-1", reviewNote: null } : null) },
  },
}));
vi.mock("../lib/data-plane.js", async (original) => ({
  ...(await original<object>()),
  credentialIntakeKey: async () => ({ keyId: "k", publicKey: "p" }),
  textVersions: async () => [{ version: 3, active: true }],
}));

const { textsRouter: router } = await import("./texts.js");
const { errorMiddleware } = await import("../lib/http.js");

const intake = (kind: string, target: Record<string, unknown>, create = false) =>
  new Promise<{ status: number; data: Record<string, unknown> }>((resolve) => {
    let status = 200;
    const req = { method: "POST", url: "/intake", originalUrl: "/intake", headers: {}, query: {}, body: { kind, for: target, ...(create ? { create } : {}) } } as unknown as Request;
    const res = { status: (code: number) => ((status = code), res), setHeader: () => res, json: (p: { data?: Record<string, unknown> }) => (resolve({ status, data: p.data ?? {} }), res) } as unknown as Response;
    router(req, res, (err?: unknown) => errorMiddleware(err, req, res, () => resolve({ status: 404, data: {} })));
  });

beforeEach(() => Object.assign(m, { person: "user-1", canEdit: true, agentAdmin: false, orgAdmin: false, config: { planModePrompt: MARKER } }));

describe("POST /texts/intake", () => {
  it("names an agent setting's slot, for the agent's editors and agent admins", async () => {
    const setting = { agentSlug: "helper", settingKey: "planModePrompt" };
    expect((await intake("agent-setting", setting)).data).toMatchObject({ slot: "agents/agent-1/setting/planModePrompt", base: 3 });
    expect((await intake("agent-setting", { ...setting, settingKey: "trigger.new" })).data).toMatchObject({ slot: "agents/agent-1/setting/trigger.new" });
    expect((await intake("agent-setting", { ...setting, settingKey: "sandboxRepo" })).status).toBe(400);
    m.canEdit = false;
    expect((await intake("agent-setting", setting)).status).toBe(403);
    m.agentAdmin = true;
    expect((await intake("agent-setting", setting)).status).toBe(200);
  });

  it("names a design system's slots, for its creator and agent admins", async () => {
    expect((await intake("design-system", { designSystemId: "ds-1" })).data).toMatchObject({ slot: expect.stringContaining("ds-1"), base: 3 });
    expect((await intake("design-tokens", {}, true)).data).toMatchObject({ rowId: expect.any(String) });
    expect((await intake("design-tokens", { designSystemId: "ds-2" })).status).toBe(404);
    m.person = "user-2";
    expect((await intake("design-system", { designSystemId: "ds-1" })).status).toBe(403);
  });

  it("names a review note's slot, for org admins", async () => {
    expect((await intake("connector-note", { connectorId: "srv-1" })).status).toBe(403);
    m.orgAdmin = true;
    expect((await intake("connector-note", { connectorId: "srv-1" })).data).toMatchObject({ slot: expect.stringContaining("srv-1") });
    expect((await intake("connector-note", { connectorId: "srv-2" })).status).toBe(404);
  });

  it("names a delegation reason's slot, for the calling agent's editors and agent admins, without reading the one in use", async () => {
    const reason = { agentSlug: "helper", calleeSlug: "ledger" };
    const { data } = await intake("delegation-reason", reason);
    expect(data).toMatchObject({ slot: "agent_delegation_grants/agent-1/agent-2/reason" });
    expect(data).not.toHaveProperty("base");
    expect((await intake("delegation-reason", { ...reason, calleeSlug: "none" })).status).toBe(404);
    m.canEdit = false;
    expect((await intake("delegation-reason", reason)).status).toBe(403);
  });
});
