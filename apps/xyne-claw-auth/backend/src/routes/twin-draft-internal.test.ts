import type { NextFunction, Request, Response } from "express";
import { beforeEach, expect, it, vi } from "vitest";

const record = vi.hoisted(() => vi.fn());
vi.mock("../services/twinResponseFeedback.js", () => ({ recordTwinApprovalOutcome: record }));
vi.mock("../lib/users-jit.js", () => ({ resolveCanonicalUserIdOrSelf: async (id: string) => `claw-${id}` }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../acl/guard.js", () => ({ guard: () => (_q: Request, _s: Response, next: NextFunction) => next() }));

/** What Spaces' delegation token on the request says (middleware/require-auth.ts). */
const person = vi.hoisted(() => ({ value: { spacesUserId: "u1" } as { spacesUserId: string; workspaceId?: string } | "rejected" | "unavailable" }));
vi.mock("../middleware/require-auth.js", () => ({ delegatedPerson: async () => person.value }));
const actedAs = vi.hoisted(() => vi.fn());
vi.mock("../acl/identity.js", () => ({ userPrincipal: async (userId: string) => ({ kind: "user", userId }) }));
vi.mock("../acl/principal.js", () => ({ enterAs: (_q: Request, p: { userId: string }, next: NextFunction) => (actedAs(p.userId), next()) }));

import { twinDraftInternalRouter } from "./twin-draft-internal.js";

const draft = { conversationId: "c1", channelId: "ch1", mentionedUserId: "u1", workspaceId: "ws1", action: "reply", message: "hello" };

/** POST /action's answer, through its whole stack. */
async function post(body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  const layer = (twinDraftInternalRouter as unknown as { stack: Array<{ route: { stack: Array<{ handle: (q: unknown, s: unknown, next: (err?: unknown) => void) => unknown }> } }> }).stack[0]!;
  const out = { status: 200, body: undefined as unknown };
  const res = { status: (s: number) => ((out.status = s), res), json: (b: unknown) => ((out.body = b), res) };
  const req = { body };
  for (const { handle } of layer.route.stack) {
    let passed = false;
    await handle(req, res, (err) => {
      if (err) throw err;
      passed = true;
    });
    if (!passed) break;
  }
  return out;
}

beforeEach(() => {
  vi.clearAllMocks();
  person.value = { spacesUserId: "u1" };
});

it.each([
  [{ action: "approved" }, "accepted", "hello"],
  [{ action: "approved", editedMessage: " hello " }, "accepted", "hello"],
  [{ action: "approved", editedMessage: "hi there" }, "accepted_edited", "hi there"],
])("records %o as %s", async (body, outcome, final) => {
  expect(await post({ ...body, actorUserId: "u1", draft })).toEqual({ status: 200, body: { ok: true } });
  expect(record).toHaveBeenCalledWith(expect.objectContaining({ mentionedUserId: "claw-u1", targetChannelId: "ch1" }), outcome, final);
  expect(actedAs).toHaveBeenCalledWith("claw-u1");
});

it("records a decline", async () => {
  await post({ action: "decline", actorUserId: "u1", draft });
  expect(record).toHaveBeenCalledWith(expect.anything(), "declined");
});

it("refuses another person's draft and unknown actions", async () => {
  person.value = { spacesUserId: "u2" };
  expect((await post({ action: "approved", actorUserId: "u1", draft })).status).toBe(403);
  person.value = { spacesUserId: "u1", workspaceId: "ws2" };
  expect((await post({ action: "approved", actorUserId: "u1", draft })).status).toBe(403);
  person.value = { spacesUserId: "u1", workspaceId: "ws1" };
  expect((await post({ action: "approve", actorUserId: "u1", draft })).status).toBe(400);
  expect(record).not.toHaveBeenCalled();
});

it("takes the person only from Spaces' delegation", async () => {
  person.value = "rejected";
  expect((await post({ action: "approved", actorUserId: "u1", draft })).status).toBe(401);
  person.value = "unavailable";
  expect((await post({ action: "approved", actorUserId: "u1", draft })).status).toBe(503);
  person.value = { spacesUserId: "u1" };
  expect((await post({ action: "approved", draft: { ...draft, mentionedUserId: undefined } })).status).toBe(400);
  expect(record).not.toHaveBeenCalled();
  expect(await post({ action: "approved", draft })).toEqual({ status: 200, body: { ok: true } });
});
