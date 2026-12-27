/** An approved call to one of our own write tools: its sealed texts are opened on the approver's signature. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  open: vi.fn(async (_owner: object, call: { params: object }) => ({ ...call.params, description: "Sorts tickets" })),
  logged: [] as string[],
  DataPlaneError: class extends Error { constructor(public status: number, public reason?: string) { super(reason); } },
}));
vi.mock("./data-plane.js", () => ({ openOwnToolCall: m.open, DataPlaneError: m.DataPlaneError }));
vi.mock("../repositories/index.js", () => ({ agentRepository: { findBySlug: async (slug: string, orgId: string) => (slug === "helper" ? { id: "ag-1", orgId } : null) } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: (line: string) => m.logged.push(line), error: vi.fn() }) }));

const { openApprovedCall } = await import("./own-tool-call.js");

const params = { slug: "triage", description: `sealed:r_${"a".repeat(24)}` };
const call = { tool: "update-agent", params, userId: "u1", orgId: "o1", deviceSignature: "d.s.g", conversation: "conv-1", agent: "helper" };

beforeEach(() => { vi.clearAllMocks(); m.logged.length = 0; });

describe("openApprovedCall", () => {
  it("opens the call for the person and the conversation it was made in", async () => {
    expect(await openApprovedCall(call)).toEqual({
      ok: true,
      params: { slug: "triage", description: "Sorts tickets" },
      madeIn: { orgId: "o1", userId: "u1", agentId: "ag-1", conversationId: "conv-1" },
    });
    expect(m.open).toHaveBeenCalledWith(
      { orgId: "o1", userId: "u1", agentId: "ag-1", conversationId: "conv-1" },
      { tool: "update-agent", params, deviceSignature: "d.s.g", conversation: "conv-1", agent: "helper", subagent: undefined },
    );
  });

  it("asks nothing of a call with no sealed text", async () => {
    const plain = { slug: "helper", newName: "Two" };
    expect(await openApprovedCall({ ...call, tool: "clone-agent", params: plain, deviceSignature: undefined })).toEqual({ ok: true, params: plain });
    expect(m.open).not.toHaveBeenCalled();
  });

  it("needs a signature, the conversation and its agent", async () => {
    expect(await openApprovedCall({ ...call, deviceSignature: undefined })).toMatchObject({ ok: false, reason: "device-signature-required" });
    expect(await openApprovedCall({ ...call, conversation: undefined })).toMatchObject({ ok: false });
    expect(await openApprovedCall({ ...call, agent: "gone" })).toMatchObject({ ok: false });
    expect(m.open).not.toHaveBeenCalled();
  });

  it("names a refused signature, and only says so for anything else", async () => {
    m.open.mockRejectedValueOnce(new m.DataPlaneError(403, "signature-wrong-params"));
    expect(await openApprovedCall(call)).toMatchObject({ ok: false, reason: "signature-wrong-params" });
    m.open.mockRejectedValueOnce(new m.DataPlaneError(403, "text-not-of-this-call"));
    expect(await openApprovedCall(call)).toEqual({ ok: false, error: "This action's text can't be opened any more. Ask for it again." });
    m.open.mockRejectedValueOnce(new m.DataPlaneError(503, "vault-down"));
    expect(await openApprovedCall(call)).toEqual({ ok: false, error: "Couldn't open this action's text just now. Try again." });
  });
});
