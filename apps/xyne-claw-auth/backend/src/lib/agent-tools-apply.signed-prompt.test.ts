/** A prompt an approved agent tool changes is put with the approver's signature over the call. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ storeText: vi.fn(), update: vi.fn(async () => ({})), audit: vi.fn(async () => undefined) }));

vi.mock("../db.js", () => ({ prisma: { user: { findUnique: async () => ({ orgId: "org-1" }) } } }));
vi.mock("../config.js", () => ({ CONFIG: {} }));
vi.mock("../repositories/index.js", () => ({
  agentRepository: {
    findBySlug: async () => ({ id: "agent-1", orgId: "org-1", slug: "triage", ownerUserId: "user-1", config: {} }),
    createAndActivatePromptVersion: vi.fn(),
    update: m.update,
  },
  agentShareRepository: { findByAgentAndUser: async () => null },
  subagentDefinitionRepository: { findByName: async () => ({ id: "sub-1", orgId: "org-1", createdByUserId: "user-1" }), update: async () => ({}) },
  subagentShareRepository: { findBySubagentAndUser: async () => null },
}));
vi.mock("./audit.js", () => ({ writeAuditLog: m.audit }));
vi.mock("./data-plane.js", () => {
  class DataPlaneError extends Error {
    constructor(readonly status: number, readonly reason: string) { super(reason); }
  }
  return { DataPlaneError, storeText: m.storeText, isPersonsText: (err: unknown) => err instanceof DataPlaneError && err.reason === "text-needs-signature" };
});

const { applyAgentToolAction } = await import("./agent-tools-apply.js");
const { DataPlaneError } = await import("./data-plane.js");
const params = { slug: "triage", systemPrompt: "Be brief." };

beforeEach(() => {
  m.storeText.mockReset().mockResolvedValue({ changed: true });
  m.update.mockClear();
});

describe("update-agent", () => {
  it("passes the signature on with the parameters it was made for", async () => {
    const signed = { deviceSignature: "sig", conversation: "conv-1", agent: "builder" };
    expect(await applyAgentToolAction("update-agent", params, "user-1", signed)).toMatchObject({ ok: true });
    expect(m.storeText.mock.calls[0]![3]).toEqual({ plain: "Be brief.", reason: "agent-tool-approved", approval: { ...signed, params } });
  });

  it("says where to approve a prompt that needs a signature, and changes nothing", async () => {
    m.storeText.mockRejectedValue(new (DataPlaneError as unknown as new (s: number, r: string) => Error)(403, "text-needs-signature"));
    const outcome = await applyAgentToolAction("update-agent", { ...params, name: "New" }, "user-1");
    expect(outcome).toMatchObject({ ok: false, error: expect.stringContaining("approve this in Xyne Spaces"), reason: "device-signature-required" });
    expect(m.update).not.toHaveBeenCalled();
  });

  it("names why a signature was refused, so the browser can sign again", async () => {
    const refuse = (status: number, reason: string) => m.storeText.mockRejectedValueOnce(new (DataPlaneError as unknown as new (s: number, r: string) => Error)(status, reason));
    refuse(403, "device-unknown");
    expect(await applyAgentToolAction("update-agent", params, "user-1")).toMatchObject({ ok: false, reason: "device-unknown" });
    refuse(503, "vault unavailable");
    expect(await applyAgentToolAction("update-agent", params, "user-1")).not.toHaveProperty("reason");
  });
});

describe("update-subagent", () => {
  it("writes the same audit row as the subagent's page, marked as from a card", async () => {
    m.audit.mockClear();
    expect(await applyAgentToolAction("update-subagent", { name: "reviewer", description: "Reviews plans" }, "user-1")).toMatchObject({ ok: true });
    expect(m.audit.mock.calls).toEqual([[{
      orgId: "org-1", actorUserId: "user-1", eventType: "SUBAGENT_UPDATED", targetId: "sub-1", description: "Subagent sub-1: update description",
      metadata: { kind: "subagent", action: "update", card: true, changed: ["description"] },
    }]]);
  });
});
