import type { NextFunction, Request, Response } from "express";
import { beforeEach, expect, it, vi } from "vitest";

const record = vi.hoisted(() => vi.fn());
vi.mock("../services/twinResponseFeedback.js", () => ({ recordTwinApprovalOutcome: record }));
vi.mock("../lib/users-jit.js", () => ({ resolveCanonicalUserIdOrSelf: async (id: string) => `claw-${id}` }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../acl/guard.js", () => ({ guard: () => (_q: Request, _s: Response, next: NextFunction) => next() }));

import { twinDraftInternalRouter } from "./twin-draft-internal.js";

const draft = { conversationId: "c1", channelId: "ch1", mentionedUserId: "u1", workspaceId: "ws1", action: "reply", message: "hello" };

/** The handler's answer (the last one of POST /action). */
async function post(body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  const layer = (twinDraftInternalRouter as unknown as { stack: Array<{ route: { stack: Array<{ handle: (q: unknown, s: unknown) => Promise<void> }> } }> }).stack[0]!;
  const out = { status: 200, body: undefined as unknown };
  const res = { status: (s: number) => ((out.status = s), res), json: (b: unknown) => ((out.body = b), res) };
  await layer.route.stack.at(-1)!.handle({ body }, res);
  return out;
}

beforeEach(() => record.mockReset());

it.each([
  [{ action: "approved" }, "accepted", "hello"],
  [{ action: "approved", editedMessage: " hello " }, "accepted", "hello"],
  [{ action: "approved", editedMessage: "hi there" }, "accepted_edited", "hi there"],
])("records %o as %s", async (body, outcome, final) => {
  expect(await post({ ...body, actorUserId: "u1", draft })).toEqual({ status: 200, body: { ok: true } });
  expect(record).toHaveBeenCalledWith(expect.objectContaining({ mentionedUserId: "claw-u1", targetChannelId: "ch1" }), outcome, final);
});

it("records a decline", async () => {
  await post({ action: "decline", actorUserId: "u1", draft });
  expect(record).toHaveBeenCalledWith(expect.anything(), "declined");
});

it("refuses another person's draft and unknown actions", async () => {
  expect((await post({ action: "approved", actorUserId: "u2", draft })).status).toBe(403);
  expect((await post({ action: "approve", actorUserId: "u1", draft })).status).toBe(400);
  expect(record).not.toHaveBeenCalled();
});
