import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

const m = vi.hoisted(() => ({
  takeApprovalRetry: vi.fn(),
  returnApprovalRetry: vi.fn(async () => {}),
  rerun: vi.fn(),
  claimOrQueue: vi.fn(),
  publishQueueNotice: vi.fn(async () => {}),
  runSignedCommand: vi.fn(async () => {}),
  drainNextQueued: vi.fn(async () => {}),
  setSession: vi.fn(async () => {}),
  toResolvedAgent: vi.fn(),
}));
vi.mock("../lib/approval-retry.js", () => ({ RUN_APPROVAL_REQUIRED: "approval-required", takeApprovalRetry: m.takeApprovalRetry, returnApprovalRetry: m.returnApprovalRetry }));
vi.mock("../queue/provider-retry-worker.js", () => ({ rerun: m.rerun }));
vi.mock("../middleware/require-auth.js", () => ({ verifiedUser: () => ({ via: "session" }) }));
vi.mock("../lib/session-context.js", () => ({ setSession: m.setSession }));
vi.mock("../acl/guard.js", () => ({ guard: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock("../acl/principal.js", () => ({ principalOf: () => ({ ids: ["u1"] }) }));
vi.mock("../lib/data-plane.js", () => ({ signedCommand: (s: string) => (JSON.parse(Buffer.from(s.split(".")[1]!, "base64url").toString()) as { command?: string }).command }));
vi.mock("../lib/conversation-gate.js", () => ({ claimOrQueue: m.claimOrQueue }));
vi.mock("../lib/queue-notice.js", () => ({ publishQueueNotice: m.publishQueueNotice, queueEventFor: () => ({ kind: "queued", depth: 1 }) }));
vi.mock("../lib/resolved-agent.js", () => ({ toResolvedAgent: m.toResolvedAgent }));
vi.mock("../repositories/index.js", () => ({ agentRepository: { findBySlug: async () => ({ id: "a1" }) } }));
vi.mock("./webhook.js", () => ({ runSignedCommand: m.runSignedCommand, drainNextQueued: m.drainNextQueued }));

const { CommandFailed, CommandNotApproved, CommandUsed } = await import("../lib/webhook-commands/context.js");
const { approvalRetryRouter } = await import("./approval-retry.js");

const kept = { retry: { userId: "u1", task: "Reply to message msg", agentSlug: "helper", orgId: "o1", conversationId: "conv", channelId: "chan", message: "msg" } };

async function approve(command?: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const layers = (approvalRetryRouter as unknown as { stack: Array<{ route: { stack: Array<{ handle: (req: Request, res: Response) => Promise<void> }> } }> }).stack;
  const out = { status: 200, body: {} as Record<string, unknown> };
  const res = {
    status(code: number) {
      out.status = code;
      return res;
    },
    json(body: Record<string, unknown>) {
      out.body = body;
    },
  };
  const deviceSignature = `d.${Buffer.from(JSON.stringify({ message: "msg", command })).toString("base64url")}.s`;
  await layers[0]!.route.stack.at(-1)!.handle({ body: { token: "6f1c2b9a-1111-4222-8333-444455556666", deviceSignature } } as Request, res as unknown as Response);
  return out;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.takeApprovalRetry.mockResolvedValue(kept);
  m.toResolvedAgent.mockResolvedValue({ slug: "helper", spacesAppUserId: "bot", bot: { clawAgentId: "a1", workspaceId: "w1" } });
  m.claimOrQueue.mockResolvedValue({ kind: "run", slotToken: "slot" });
  m.rerun.mockResolvedValue({ ok: true, sessionId: "s1" });
});

describe("POST /approval-retry", () => {
  it("carries out a control command without starting a run", async () => {
    expect(await approve("/clear")).toEqual({ status: 200, body: { success: true } });
    expect(m.runSignedCommand).toHaveBeenCalledWith(expect.anything(), kept.retry, expect.objectContaining({ command: "/clear", message: "msg" }), expect.anything());
    expect(m.claimOrQueue).not.toHaveBeenCalled();
    expect(m.rerun).not.toHaveBeenCalled();
  });

  it("keeps the message when its command wasn't carried out, and not when it was before", async () => {
    m.runSignedCommand.mockRejectedValueOnce(new CommandFailed());
    expect((await approve("/stop")).status).toBe(502);
    m.runSignedCommand.mockRejectedValueOnce(new CommandNotApproved());
    expect((await approve("/stop")).status).toBe(403);
    expect(m.returnApprovalRetry).toHaveBeenCalledTimes(2);
    m.runSignedCommand.mockRejectedValueOnce(new CommandUsed());
    expect(await approve("/stop")).toEqual({ status: 409, body: { success: false, error: "command-used" } });
    expect(m.returnApprovalRetry).toHaveBeenCalledTimes(2);
  });

  it("starts the message's run in the conversation's slot, and frees it when the run doesn't start", async () => {
    expect((await approve()).body).toEqual({ success: true, sessionId: "s1" });
    expect(m.drainNextQueued).not.toHaveBeenCalled();
    m.rerun.mockResolvedValueOnce({ ok: false, status: 503, error: "busy" });
    expect((await approve()).status).toBe(503);
    expect(m.drainNextQueued).toHaveBeenCalledWith("conv", "helper", "slot");
    expect(m.returnApprovalRetry).toHaveBeenCalledTimes(1);
  });

  it("starts the run in its own sender's context, as their own message", async () => {
    const context = { senderId: "u1", senderSpacesUserId: "s-u1", task: "Reply to message msg" };
    const own = { retry: { ...kept.retry, startedByPerson: true, alreadyPersisted: true, recordingRefs: [{ attachmentId: "att-1", fileName: "demo.mp4", mimeType: "video/mp4", fileSize: 10 }] }, context };
    m.takeApprovalRetry.mockResolvedValueOnce(own);
    await approve();
    expect(m.rerun).toHaveBeenCalledWith(own.retry, expect.any(String));
    expect(m.setSession).toHaveBeenCalledWith("s1", expect.objectContaining({ ...context, runMessage: "msg" }));
    m.takeApprovalRetry.mockResolvedValueOnce(own);
    m.claimOrQueue.mockResolvedValueOnce({ kind: "queued", accepted: true, interrupted: false, enq: {} });
    await approve();
    expect(m.claimOrQueue).toHaveBeenLastCalledWith(expect.objectContaining({ message: expect.objectContaining({ spacesUserId: "s-u1", startedByPerson: true, alreadyPersisted: true, recordingRefs: own.retry.recordingRefs }) }));
  });

  it("a message that plans first still does when it has to wait", async () => {
    m.takeApprovalRetry.mockResolvedValueOnce({ ...kept, retry: { ...kept.retry, mode: "plan" } });
    m.claimOrQueue.mockResolvedValueOnce({ kind: "queued", accepted: true, interrupted: false, enq: {} });
    await approve();
    expect(m.claimOrQueue).toHaveBeenLastCalledWith(expect.objectContaining({ message: expect.objectContaining({ mode: "plan" }) }));
  });

  it("starts nothing for anyone but the sender", async () => {
    m.takeApprovalRetry.mockResolvedValueOnce(undefined);
    expect((await approve()).status).toBe(404);
    expect(m.claimOrQueue).not.toHaveBeenCalled();
    expect(m.rerun).not.toHaveBeenCalled();
  });

  it("queues the message behind a run that is going on, /queue without interrupting it", async () => {
    m.claimOrQueue.mockResolvedValue({ kind: "queued", accepted: true, interrupted: false, enq: {} });
    expect((await approve("/queue-add")).body).toEqual({ success: true });
    expect(m.claimOrQueue).toHaveBeenCalledWith(expect.objectContaining({ explicitQueueOnly: true, message: expect.objectContaining({ runMessage: "msg", conversationId: "conv" }) }));
    expect(m.rerun).not.toHaveBeenCalled();
    m.claimOrQueue.mockResolvedValue({ kind: "queued", accepted: false, interrupted: false, enq: { full: true } });
    expect((await approve()).status).toBe(409);
    expect(m.returnApprovalRetry).toHaveBeenCalledTimes(1);
  });
});
