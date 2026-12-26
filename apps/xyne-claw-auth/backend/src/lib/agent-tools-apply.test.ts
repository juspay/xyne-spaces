/** Adding an MCP server from an approved create-mcp card: what it takes, stores and logs. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ create: vi.fn(async (_args: { data: unknown }) => ({ id: "srv-1" })), audit: vi.fn(async (_row: unknown) => undefined), info: vi.fn() }));
vi.mock("../db.js", () => ({
  prisma: { mcpServer: { findFirst: vi.fn(async () => null), create: m.create }, user: { findUnique: vi.fn(async () => ({ orgId: "org-1" })) } },
}));
vi.mock("../repositories/index.js", () => ({ agentRepository: {}, agentShareRepository: {}, subagentDefinitionRepository: {}, subagentShareRepository: {} }));
vi.mock("../middleware/agent-acl.js", () => ({ isAgentAdmin: vi.fn() }));
vi.mock("./agent-card.js", () => ({}));
vi.mock("./data-plane.js", () => ({}));
vi.mock("./audit.js", () => ({ writeAuditLog: m.audit }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: m.info, warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

const { applyAgentToolAction } = await import("./agent-tools-apply.js");
const add = (url: string) => applyAgentToolAction("create-mcp", { name: "Acme", url, headerNames: ["X-Api-Key"] }, "user-a");

beforeEach(() => vi.clearAllMocks());

describe("create-mcp", () => {
  it("stores the headers as credential fields, and logs the address by its origin and parameter names", async () => {
    expect(await add("https://acme.example/hooks/path-1?region=eu")).toMatchObject({ ok: true });
    expect(m.create.mock.lastCall![0]).toMatchObject({
      data: { custom: { create: { credentialForm: { fields: [{ name: "X-Api-Key" }] }, httpConfigTemplate: { headers: { "X-Api-Key": "{{X-Api-Key}}" } } } } },
    });
    expect(m.audit).toHaveBeenCalledWith(expect.objectContaining({ metadata: { url: "https://acme.example?region", headerNames: ["X-Api-Key"] } }));
    expect(m.info.mock.lastCall![0]).toContain("url=https://acme.example?region by=");
  });

  it("takes a credential in the address only as a field, like the catalog route", async () => {
    expect(await add("https://acme.example/mcp?api_key=typed")).toMatchObject({ ok: false, error: expect.stringMatching(/credential field/) });
    expect(m.create).not.toHaveBeenCalled();
  });
});
