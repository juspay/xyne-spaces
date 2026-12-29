import { beforeEach, describe, expect, it, vi } from "vitest";

const plane = vi.hoisted(() => ({ checkCommand: vi.fn(async () => {}) }));
vi.mock("../data-plane.js", () => {
  class DataPlaneError extends Error {
    constructor(readonly status: number, message: string, readonly reason?: string) {
      super(message);
    }
  }
  return { ...plane, DataPlaneError, commandProof: (s: { deviceSignature: string; message: string }) => ({ scopeToken: "scope", deviceSignature: s.deviceSignature, message: s.message }) };
});
const clearSession = vi.hoisted(() => vi.fn(async (_body: Record<string, unknown>) => ({ status: 200, body: {} })));
vi.mock("../run-control.js", () => ({ clearSession }));
vi.mock("../../repositories/index.js", () => ({ activeGoalRepository: { findActiveByConversation: async () => null } }));
vi.mock("../loop-command-defs.js", () => ({ findRunnableLoopCommand: async () => null, toLoopDef: () => null }));

const { DataPlaneError } = await import("../data-plane.js");
const { CommandFailed, CommandNotApproved, CommandUsed } = await import("./context.js");
const { handleSignedCommand } = await import("./signed.js");

const reply = vi.fn(async (_text: string) => {});
const reconcileStoppedRuns = vi.fn(async () => ({ stopped: 1, cleaned: 0, queued: 0, hadRunningRows: true }));
const run = (command: string) =>
  handleSignedCommand(
    {
      agent: { id: "a1", slug: "helper", name: "Helper", orgId: "o1", bot: { clawAgentId: "a1", workspaceId: "w1" }, spacesAppId: "app", spacesAppUserId: "bot", isDefault: false },
      payload: { conversationId: "conv", channelId: "chan", userId: "u1" },
      log: { info: () => {}, warn: () => {}, error: () => {} } as never,
      reply,
      attach: async () => {},
      reconcileStoppedRuns,
    },
    { command, deviceSignature: "d.p.s", message: "msg" },
  );

beforeEach(() => {
  vi.clearAllMocks();
});

describe("handleSignedCommand", () => {
  it("does nothing the data plane didn't approve", async () => {
    plane.checkCommand.mockRejectedValueOnce(new DataPlaneError(403, "data plane: 403", "signature-wrong-command"));
    await expect(run("/stop")).rejects.toBeInstanceOf(CommandNotApproved);
    expect(reconcileStoppedRuns).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  });

  it("does nothing, and says so to nobody, for a command that was carried out before", async () => {
    plane.checkCommand.mockRejectedValueOnce(new DataPlaneError(403, "data plane: 403", "command-used"));
    await expect(run("/stop")).rejects.toBeInstanceOf(CommandUsed);
    clearSession.mockResolvedValueOnce({ status: 403, body: { error: "command-used" } });
    await expect(run("/clear")).rejects.toBeInstanceOf(CommandUsed);
    expect(reconcileStoppedRuns).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  });

  it("asks to try again when the data plane doesn't answer", async () => {
    plane.checkCommand.mockRejectedValueOnce(new DataPlaneError(503, "unreachable"));
    await expect(run("/stop")).rejects.toBeInstanceOf(CommandFailed);
    expect(reconcileStoppedRuns).not.toHaveBeenCalled();
    expect(reply.mock.calls[0]![0]).toContain("try again");
  });

  it("carries out an approved command", async () => {
    await run("/stop");
    expect(plane.checkCommand).toHaveBeenCalledWith(expect.objectContaining({ command: "/stop", message: "msg" }), expect.objectContaining({ id: "a1" }), "u1", "conv");
    expect(reconcileStoppedRuns).toHaveBeenCalledWith("conv", "helper");
  });

  it("leaves /clear's check to the runtime, which gets the signature", async () => {
    await run("/clear");
    expect(plane.checkCommand).not.toHaveBeenCalled();
    expect(clearSession.mock.calls[0]![0]).toMatchObject({ signed: { scopeToken: "scope", deviceSignature: "d.p.s", message: "msg" } });
    expect(reply.mock.calls[0]![0]).toContain("Cleared this thread's context");
    clearSession.mockResolvedValueOnce({ status: 403, body: {} });
    await expect(run("/clear")).rejects.toBeInstanceOf(CommandNotApproved);
    expect(reply).toHaveBeenCalledTimes(1);
    clearSession.mockResolvedValueOnce({ status: 502, body: {} });
    await expect(run("/clear")).rejects.toBeInstanceOf(CommandFailed);
    expect(reply.mock.calls[1]![0]).toContain("Please try again");
  });

  it("says a paused command is paused", async () => {
    await run("/goal");
    expect(reply.mock.calls[0]![0]).toBe("**/goal is paused for now.**");
  });
});
