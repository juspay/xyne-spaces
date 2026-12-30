import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToolResultError } from "xyne-claw-shared/mcp/shape";

const applyAgentToolAction = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ ok: true, message: "Updated" }));
const madeIn = { orgId: "org-1", userId: "claw-user-1", agentId: "agent-1", conversationId: "c1" };
const openApprovedCall = vi.fn(async (_call: Record<string, unknown>): Promise<unknown> => ({ ok: true, params: { slug: "s", description: "opened" }, madeIn }));
const runApprovedMcpWrite = vi.fn(async (_write: Record<string, unknown>) => ({ result: { content: "created #8" } }));

vi.mock("../db.js", () => ({ prisma: { user: { findUnique: async () => ({ orgId: "org-1" }) } } }));
vi.mock("./own-tool-call.js", () => ({ openApprovedCall }));
vi.mock("../config.js", () => ({ CONFIG: {} }));
vi.mock("./credentials-loader.js", () => ({ AMBIENT_USER_CREDENTIAL_SERVER_TYPES: new Set(["xyne-spaces"]) }));
vi.mock("../routes/mcp.js", () => ({
  verifyActionSignature: vi.fn(() => true),
  writeActionPayload: (a: { serverType: string; tool: string; params: unknown; userId: string; subagentId?: string }) => ({
    serverType: a.serverType,
    tool: a.tool,
    params: a.params,
    userId: a.userId,
    ...(a.subagentId ? { subagentId: a.subagentId } : {}),
  }),
}));
vi.mock("./agent-tools-apply.js", () => ({ AGENT_TOOL_SLUGS: new Set(["update-agent"]), applyAgentToolAction }));
vi.mock("./skill-apply.js", () => ({ isCreateSkillAction: () => false, applyCreateSkill: vi.fn() }));
vi.mock("./artifact-app-apply.js", () => ({ isArtifactAppAction: () => false, applyArtifactAppAction: vi.fn() }));
vi.mock("../mcp/runner.js", () => ({ callTool: vi.fn() }));
vi.mock("../mcp/connector-definitions.js", () => ({ resolveConnectorDefinitionForUser: vi.fn(async () => ({})) }));
vi.mock("./mcp-connection-relay.js", () => ({ runApprovedMcpWrite, NoConnectionError: class extends Error {} }));
vi.mock("./data-plane.js", () => ({ DataPlaneError: class extends Error {} }));

const { newWriteActionTerms, WRITE_ACTION_EXPIRED, WRITE_ACTION_TTL_SEC } = await import("./write-action-terms.js");
const { executeWriteAction } = await import("./write-actions.js");

const action = { serverType: "github", tool: "create_issue", params: { title: "t" }, userId: "claw-user-1", signature: "s", subagentId: "sub-1" };

beforeEach(() => vi.clearAllMocks());

describe("executeWriteAction", () => {
  it("runs a stored connection's write on the agent and subagent it was queued for", async () => {
    const result = await executeWriteAction(action, { agentSlug: "triage", agentOrgId: "org-1" }, { proof: { deviceSignature: "sig" } });
    expect(result).toEqual({ ok: true, content: "created #8" });
    expect(runApprovedMcpWrite.mock.calls[0]![0]).toMatchObject({
      ownerUserId: "claw-user-1",
      agentSlug: "triage",
      agentOrgId: "org-1",
      subagentId: "sub-1",
    });
  });

  it("runs our own tool on its opened call, and not at all when it can't be opened", async () => {
    const own = { serverType: "agent-tools", tool: "update-agent", params: { slug: "s", description: "sealed" }, userId: action.userId, signature: "s" };
    const approval = { proof: { deviceSignature: "sig" }, claims: { conversation: "c1", agent: "triage" } };
    expect((await executeWriteAction(own, { agentSlug: "triage" }, approval)).ok).toBe(true);
    expect(openApprovedCall.mock.calls[0]![0]).toMatchObject({ params: own.params, userId: "claw-user-1", orgId: "org-1", deviceSignature: "sig", conversation: "c1", agent: "triage" });
    expect(applyAgentToolAction).toHaveBeenCalledWith("update-agent", { slug: "s", description: "opened" }, "claw-user-1", { ...approval.claims, deviceSignature: "sig", params: own.params, madeIn });
    openApprovedCall.mockResolvedValueOnce({ ok: false, reason: "signature-used", error: "no" });
    expect(await executeWriteAction(own, { agentSlug: "triage" }, approval)).toMatchObject({ ok: false, error: "no", reason: "signature-used" });
    expect(applyAgentToolAction).toHaveBeenCalledTimes(1);
  });

  it("runs on the connection the write was queued on, until the write expires", async () => {
    const signature = `s.${newWriteActionTerms("run-1", "write", "conn-1")}`;
    expect((await executeWriteAction({ ...action, signature }, {}, {})).ok).toBe(true);
    expect(runApprovedMcpWrite.mock.calls[0]![0]).toMatchObject({ connection: "conn-1" });

    vi.useFakeTimers({ now: Date.now() + (WRITE_ACTION_TTL_SEC + 60) * 1000, toFake: ["Date"] });
    try {
      expect(await executeWriteAction({ ...action, signature }, {}, {})).toEqual({ ok: false, content: "", error: WRITE_ACTION_EXPIRED });
    } finally {
      vi.useRealTimers();
    }
    expect(runApprovedMcpWrite).toHaveBeenCalledTimes(1);
  });

  it("gives a tool's own failure as a short message, never its raw text", async () => {
    runApprovedMcpWrite.mockRejectedValueOnce(new ToolResultError("failed to create issue: POST https://api.github.com/x: 401 Bad credentials"));
    const result = await executeWriteAction(action, { agentSlug: "triage" }, { proof: { deviceSignature: "sig" } });
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
    expect(result.error).not.toContain("Bad credentials");
    expect(result.error).not.toContain("data plane");
  });

  it("hands an agent change the approver's signature with what it names, and tells the reason of a refusal", async () => {
    applyAgentToolAction.mockResolvedValueOnce({ ok: false, error: "Approve it again.", reason: "device-unknown" });
    const change = { serverType: "agent-tools", tool: "update-agent", params: { slug: "triage" }, userId: "claw-user-1", signature: "s" };
    const claims = { conversation: "conv-1", agent: "triage" };
    openApprovedCall.mockResolvedValueOnce({ ok: true, params: change.params });
    const result = await executeWriteAction(change, {}, { proof: { deviceSignature: "sig" }, claims });
    expect(applyAgentToolAction).toHaveBeenCalledWith("update-agent", change.params, "claw-user-1", { ...claims, deviceSignature: "sig", params: change.params, madeIn: undefined });
    expect(result).toMatchObject({ ok: false, error: "Approve it again.", reason: "device-unknown" });
  });
});
