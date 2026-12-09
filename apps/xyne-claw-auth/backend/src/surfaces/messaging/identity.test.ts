import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AnyChannelPlugin } from "./plugin.js";

vi.mock("../../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

vi.mock("../../db.js", () => ({ prisma: { userSurfaceIdentity: {} } }));

const writeAuditLog = vi.fn(async (..._args: unknown[]) => undefined);
vi.mock("../../lib/audit.js", () => ({ writeAuditLog }));

const verification = vi.hoisted(() => ({
  checkCode: vi.fn(),
  issueCode: vi.fn(),
  sendCode: vi.fn(),
  findCodeSender: vi.fn(),
  withdrawCode: vi.fn(async () => undefined),
  noteCodeAccepted: vi.fn(async () => undefined),
  codeStatus: vi.fn(),
  waitForCodeStatus: vi.fn(),
  describeDeliveryError: (code?: number) => `described ${code}`,
}));
vi.mock("./number-verification.js", () => verification);

const cloud = {
  key: "whatsapp-cloud",
  displayName: "WhatsApp Business",
  accountScope: "org" as const,
  senderIdFromPhone: (phone: string) => phone.replace(/\D/g, "") || null,
};
const personal = {
  key: "whatsapp",
  displayName: "WhatsApp",
  accountScope: "user" as const,
  senderIdFromPhone: (phone: string) => `${phone.replace(/\D/g, "")}@s.whatsapp.net`,
};
vi.mock("./plugin.js", () => ({ listChannels: () => [cloud, personal] }));

const store = vi.hoisted(() => ({
  getSurface: vi.fn(async (key: string) => ({ id: `surface-${key}`, status: "ACTIVE" })),
  isLinkedToAnotherUser: vi.fn(async () => false),
  linkVerifiedSender: vi.fn(),
  listOrgAccounts: vi.fn(async () => [{ config: { displayId: "+1 555 555 0100" } }]),
  toChannelAccount: (row: unknown) => row,
}));
vi.mock("./store.js", () => store);

const { confirmNumber, requestNumberCode, LinkError } = await import("./identity.js");

// Obviously fake numbers (555-01xx is reserved for fiction).
const PHONE = "+1 555 555 0123";
const DIGITS = "15555550123";
const base = { plugin: cloud as unknown as AnyChannelPlugin, orgId: "org-test", phone: PHONE, userId: "user-owner" };
const linkedAt = new Date("2026-01-01T00:00:00Z");

async function rejection(promise: Promise<unknown>): Promise<InstanceType<typeof LinkError>> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(LinkError);
  return err as InstanceType<typeof LinkError>;
}

beforeEach(() => {
  vi.clearAllMocks();
  store.isLinkedToAnotherUser.mockResolvedValue(false);
  store.linkVerifiedSender.mockResolvedValue({ ok: true, linkedAt });
  verification.findCodeSender.mockResolvedValue({
    ok: true,
    sender: { plugin: cloud, account: { id: "biz" }, template: { name: "fake_verify_code", language: "en" } },
  });
  verification.issueCode.mockResolvedValue({ ok: true, code: "424242", expiresAt: new Date(Date.now() + 600_000) });
  verification.sendCode.mockResolvedValue({ ok: true, messageId: "wamid.FAKE" });
});

describe("requestNumberCode", () => {
  it("sends a code to the number and links nothing yet", async () => {
    const out = await requestNumberCode({ ...base, surfaceId: "surface-whatsapp-cloud" });
    expect(out.expiresAt).toBeInstanceOf(Date);
    expect(verification.issueCode).toHaveBeenCalledWith({ orgId: "org-test", userId: "user-owner", digits: DIGITS });
    expect(verification.sendCode).toHaveBeenCalledWith(expect.objectContaining({ account: { id: "biz" } }), DIGITS, "424242");
    expect(store.linkVerifiedSender).not.toHaveBeenCalled();
    // Accepted, not delivered: the message id is kept so the receipt can find the code.
    expect(verification.noteCodeAccepted).toHaveBeenCalledWith({ orgId: "org-test", userId: "user-owner", digits: DIGITS }, "wamid.FAKE");
  });

  it("refuses a number already linked to someone else, before sending anything", async () => {
    store.isLinkedToAnotherUser.mockResolvedValue(true);
    const err = await rejection(requestNumberCode({ ...base, surfaceId: "surface-whatsapp-cloud" }));
    expect(err.status).toBe(409);
    expect(verification.issueCode).not.toHaveBeenCalled();
  });

  it("says so when the org has no business number to send from", async () => {
    verification.findCodeSender.mockResolvedValue({ ok: false, reason: "no_business_number" });
    const err = await rejection(requestNumberCode({ ...base, surfaceId: "s" }));
    expect(err.status).toBe(409);
    expect(err.message).toMatch(/no WhatsApp business number/);
    expect(verification.issueCode).not.toHaveBeenCalled();
  });

  it("passes rate limits through as 429", async () => {
    verification.issueCode.mockResolvedValue({ ok: false, reason: "rate_limited", scope: "number" });
    const err = await rejection(requestNumberCode({ ...base, surfaceId: "s" }));
    expect(err.status).toBe(429);
    expect(verification.sendCode).not.toHaveBeenCalled();
  });

  it("fails closed when the code cannot be stored", async () => {
    verification.issueCode.mockRejectedValue(new Error("redis down"));
    expect((await rejection(requestNumberCode({ ...base, surfaceId: "s" }))).status).toBe(503);
    expect(verification.sendCode).not.toHaveBeenCalled();
  });

  it("withdraws a code the messenger refused, and explains Meta's error code", async () => {
    verification.sendCode.mockResolvedValue({ ok: false, error: "(#131030) Recipient phone number not in allowed list", code: 131030 });
    const err = await rejection(requestNumberCode({ ...base, surfaceId: "s" }));
    expect(err.status).toBe(502);
    expect(err.message).toBe("described 131030");
    expect(verification.withdrawCode).toHaveBeenCalledWith({ orgId: "org-test", userId: "user-owner", digits: DIGITS });
    expect(verification.noteCodeAccepted).not.toHaveBeenCalled();
  });

  it("a refusal without a code still withdraws, with a generic message", async () => {
    verification.sendCode.mockResolvedValue({ ok: false, error: "No pod is running this account right now" });
    const err = await rejection(requestNumberCode({ ...base, surfaceId: "s" }));
    expect(err.status).toBe(502);
    expect(err.message).toMatch(/Couldn't send a code/);
    expect(verification.withdrawCode).toHaveBeenCalled();
  });

  it("rejects input that is not a phone number", async () => {
    expect((await rejection(requestNumberCode({ ...base, phone: "not a phone", surfaceId: "s" }))).status).toBe(400);
  });
});

describe("confirmNumber", () => {
  it("a wrong code links nothing and says how many tries are left", async () => {
    verification.checkCode.mockResolvedValue({ outcome: "wrong", attemptsLeft: 2 });
    const err = await rejection(confirmNumber({ ...base, code: "000000" }));
    expect(err.status).toBe(400);
    expect(err.message).toContain("2 tries left");
    expect(store.linkVerifiedSender).not.toHaveBeenCalled();
    expect(writeAuditLog).not.toHaveBeenCalled();
  });

  it("an expired (or already used) code links nothing", async () => {
    verification.checkCode.mockResolvedValue({ outcome: "expired" });
    expect((await rejection(confirmNumber({ ...base, code: "424242" }))).status).toBe(410);
    expect(store.linkVerifiedSender).not.toHaveBeenCalled();
  });

  it("a burned challenge links nothing", async () => {
    verification.checkCode.mockResolvedValue({ outcome: "locked" });
    expect((await rejection(confirmNumber({ ...base, code: "424242" }))).status).toBe(429);
    expect(store.linkVerifiedSender).not.toHaveBeenCalled();
  });

  it("the right code links the number on every channel that can see it, and audits each", async () => {
    verification.checkCode.mockResolvedValue({ outcome: "ok" });
    const linked = await confirmNumber({ ...base, code: "424242" });
    expect(linked).toEqual({ senderId: DIGITS, sendTo: "+1 555 555 0100", linkedAt });
    expect(verification.checkCode).toHaveBeenCalledWith({ orgId: "org-test", userId: "user-owner", digits: DIGITS }, "424242");
    expect(store.linkVerifiedSender).toHaveBeenCalledWith({
      surfaceId: "surface-whatsapp-cloud",
      senderId: DIGITS,
      orgId: "org-test",
      userId: "user-owner",
    });
    expect(store.linkVerifiedSender).toHaveBeenCalledWith(
      expect.objectContaining({ surfaceId: "surface-whatsapp", senderId: `${DIGITS}@s.whatsapp.net` }),
    );
    const events = writeAuditLog.mock.calls.map(([entry]) => (entry as { eventType: string }).eventType);
    expect(events).toEqual(["CHANNEL_NUMBER_LINKED", "CHANNEL_NUMBER_LINKED"]);
  });

  it("never takes over somebody else's link", async () => {
    verification.checkCode.mockResolvedValue({ outcome: "ok" });
    store.linkVerifiedSender.mockResolvedValue({ ok: false, reason: "linked_elsewhere" });
    expect((await rejection(confirmNumber({ ...base, code: "424242" }))).status).toBe(409);
    expect(writeAuditLog).not.toHaveBeenCalled();
  });
});
