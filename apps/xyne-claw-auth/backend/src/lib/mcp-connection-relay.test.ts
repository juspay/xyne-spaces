import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ effective: null as null | Record<string, unknown> }));
const executeApproved = vi.fn(async (_input: Record<string, unknown>) => ({ content: "done" }) as { content: string; isError?: boolean });
const callTool = vi.fn(async () => ({ content: "spaces done" }));
const prepareDispatch = vi.fn(async (_u: string, serverType: string, creds: { sealed?: { handle: string } }, tool: string, params: unknown) => ({
  session: { key: "k", serverType, fingerprint: "seal:x" },
  connector: { serverType, credentials: { sealed: creds.sealed?.handle } },
  tool,
  arguments: params,
  flags: {},
}));

vi.mock("../db.js", () => ({ prisma: { user: { findUnique: vi.fn(async () => ({ orgId: "org-1" })) } } }));
const clawAgentIdForSlug = vi.fn(async (_slug?: string, _org?: string) => "agent-9" as string | null);
vi.mock("../surfaces/spaces/user-auth.js", () => ({ clawAgentIdForSlug }));
vi.mock("../mcp/connector-definitions.js", () => ({ resolveConnectorDefinition: vi.fn() }));
vi.mock("../mcp/runner.js", () => ({ callTool, prepareDispatch }));
vi.mock("./credentials-loader.js", () => ({ loadEffectiveCredentials: vi.fn(async () => state.effective) }));
vi.mock("./data-plane.js", () => ({ executeApproved, connectionHealth: vi.fn(), connectionTools: vi.fn(), connectionActor: async (userId: string) => ({ orgId: "org-1", userId }) }));

const { DeviceSignatureRequiredError, NoConnectionError, runApprovedMcpWrite } = await import("./mcp-connection-relay.js");
const { ToolResultError } = await import("xyne-claw-shared/mcp/shape");
const { loadEffectiveCredentials } = await import("./credentials-loader.js");

const SCOPE = { org: "org-1", user: "user-1", path: "creds/mcp/user/srv-1" };
const write = {
  ownerUserId: "user-1",
  actorUserId: "user-1",
  serverType: "github",
  tool: "create_issue",
  params: { title: "t", body: "b", labels: ["x"] },
  proof: { deviceSignature: "sig" },
  claims: { conversation: "conv-1", agent: "ask-ai", subagent: undefined },
};

beforeEach(() => {
  vi.clearAllMocks();
  state.effective = { source: "user", connectionId: "c", credentials: {}, isUserOwned: true, sealed: { scope: SCOPE, handle: "cred-1", ciphertext: "ct" } };
});

describe("runApprovedMcpWrite", () => {
  it("runs a stored connection's write at the data plane with canonical args, the row's scope and the person's proof", async () => {
    const { result } = await runApprovedMcpWrite(write);
    expect(result).toEqual({ content: "done" });
    expect(callTool).not.toHaveBeenCalled();
    const input = executeApproved.mock.calls[0]![0];
    expect(input).toMatchObject({
      actor: { orgId: "org-1", userId: "user-1" },
      credential: SCOPE,
      argsJson: '{"body":"b","labels":["x"],"title":"t"}',
      proof: { deviceSignature: "sig" },
      conversation: "conv-1",
      agent: "ask-ai",
    });
    expect(input["dispatch"]).toMatchObject({ connector: { credentials: { sealed: "cred-1" } }, tool: "create_issue" });
  });

  it("refuses a stored connection's write without a proof, before reaching the data plane", async () => {
    await expect(runApprovedMcpWrite({ ...write, proof: undefined })).rejects.toBeInstanceOf(DeviceSignatureRequiredError);
    expect(executeApproved).not.toHaveBeenCalled();
  });

  it("runs an issued credential (Spaces) here, needing no proof", async () => {
    state.effective = { source: "user", connectionId: "c", credentials: { agentToken: "t" }, isUserOwned: true };
    const { result } = await runApprovedMcpWrite({ ...write, serverType: "xyne-spaces", proof: undefined });
    expect(result).toEqual({ content: "spaces done" });
    expect(executeApproved).not.toHaveBeenCalled();
  });

  it("runs only on the connection the write was queued on", async () => {
    await runApprovedMcpWrite({ ...write, connection: "c" });
    expect(executeApproved).toHaveBeenCalledTimes(1);
    await expect(runApprovedMcpWrite({ ...write, connection: "other" })).rejects.toThrow("has changed since this was requested");
    expect(executeApproved).toHaveBeenCalledTimes(1);
  });

  it("reports no connection, and a tool error the data plane returned", async () => {
    state.effective = null;
    await expect(runApprovedMcpWrite(write)).rejects.toBeInstanceOf(NoConnectionError);
    state.effective = { source: "user", connectionId: "c", credentials: {}, isUserOwned: true, sealed: { scope: SCOPE, handle: "cred-1", ciphertext: "ct" } };
    executeApproved.mockResolvedValueOnce({ content: "Not Found", isError: true });
    await expect(runApprovedMcpWrite(write)).rejects.toThrow("Not Found");
    executeApproved.mockResolvedValueOnce({ content: "401 Bad credentials", isError: true });
    await expect(runApprovedMcpWrite(write)).rejects.toBeInstanceOf(ToolResultError);
  });

  it("names the write's agent in the scope token when the connection isn't the person's own", async () => {
    await runApprovedMcpWrite({ ...write, agentSlug: "triage", agentOrgId: "org-1" });
    expect(clawAgentIdForSlug).not.toHaveBeenCalled();
    expect(executeApproved.mock.calls[0]![0]["actor"]).toEqual({ orgId: "org-1", userId: "user-1", agentId: undefined });
    state.effective = { ...state.effective, source: "agent" };
    await runApprovedMcpWrite({ ...write, agentSlug: "triage", agentOrgId: undefined });
    // No org from the caller: the connection's, as the loader falls back.
    expect(clawAgentIdForSlug).toHaveBeenCalledWith("triage", "org-1");
    expect(executeApproved.mock.calls[1]![0]["actor"]).toEqual({ orgId: "org-1", userId: "user-1", agentId: "agent-9" });
  });

  it("resolves the connection on the agent (and subagent) the write was queued for", async () => {
    await runApprovedMcpWrite({ ...write, agentSlug: "triage", agentOrgId: "org-1", subagentId: "sub-1" });
    expect(loadEffectiveCredentials).toHaveBeenCalledWith("user-1", "github", "triage", undefined, "org-1", "sub-1");
    expect((prepareDispatch.mock.calls[0] as unknown[])[5]).toBe("triage");
  });
});
