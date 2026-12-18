/**
 * One-time codes that prove a person controls a phone number before it is
 * linked to them (identity.ts).
 *
 * A link decides whose connectors and data a WhatsApp message runs against.
 * Taken at face value, anyone in an org could type a colleague's number and
 * have that colleague's messages run as themselves, so the number has to
 * answer for itself first: we send it a code, and only whoever reads that
 * phone can type it back.
 *
 * A challenge lives in Redis and is:
 *  - bound to (org, signed-in user, number), so a code is useless to any
 *    session but the one that asked for it;
 *  - stored as an HMAC, never as the code;
 *  - short-lived (CODE_TTL_S) and single-use: the first right answer deletes it;
 *  - burned after MAX_ATTEMPTS wrong answers;
 *  - replaced when a new code is asked for, so only the newest one works.
 *
 * Issuing is rate-limited per number (nobody floods a phone with codes) and
 * per user (nobody walks the number space). Unlike the awakening cap this
 * FAILS CLOSED: with Redis down there is nowhere to keep a challenge, so the
 * error reaches the caller and no code is sent.
 *
 * How the code travels. WhatsApp requires one-time codes to go out through an
 * approved AUTHENTICATION template with a copy-code button, so the code is
 * only ever sent that way — one template for the whole deployment (CONFIG), from the org's business number, and never as plain
 * text (which Meta would also drop outside the 24-hour reply window). Meta
 * answering 200 means "accepted", not "delivered": whether the code reached
 * the phone arrives later as a delivery receipt on the webhook, which is
 * recorded on the challenge (recordCodeDelivery) so the person sees
 * "delivered" or "not delivered, because…" instead of waiting for nothing.
 */
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { CONFIG } from "../../config.js";
import { redisService } from "../../redis.js";
import { isRunning } from "./agent-tools.js";
import { REDIS_PREFIX } from "./const.js";
import { enqueueAndWait, waitForPush } from "./delivery.js";
import {
  listChannels,
  type AnyChannelPlugin,
  type ChannelAccount,
  type DeliveryStatus,
  type MessageTemplate,
} from "./plugin.js";
import { listOrgAccounts, toChannelAccount } from "./store.js";

export const CODE_TTL_S = 10 * 60;
export const MAX_ATTEMPTS = 5;
const CODE_LENGTH = 6;
/** Fixed windows, like the awakening cap: an hour's imprecision at the
 *  boundary costs nothing here and keeps each check to one INCR. */
export const CODES_PER_NUMBER = { max: 5, windowS: 60 * 60 };
export const CODES_PER_USER = { max: 5, windowS: 60 * 60 };

/** Who is claiming which number, in which org. `digits` are full
 *  international digits (normalizePhoneDigits). */
export interface NumberClaim {
  orgId: string;
  userId: string;
  digits: string;
}

function hmac(value: string): string {
  return createHmac("sha256", CONFIG.numberVerificationKey).update(value).digest("hex");
}

/** Keys carry a hash of the number rather than the number itself. */
function numberRef(digits: string): string {
  return hmac(`number:${digits}`).slice(0, 32);
}

function challengeKey(claim: NumberClaim): string {
  return `${REDIS_PREFIX}:verify:${claim.orgId}:${claim.userId}:${numberRef(claim.digits)}`;
}

function codeHash(claim: NumberClaim, code: string): string {
  return hmac(`code:${claim.orgId}:${claim.userId}:${claim.digits}:${code}`);
}

function redis() {
  return redisService.getConnection();
}

async function overLimit(key: string, limit: { max: number; windowS: number }): Promise<boolean> {
  const used = await redis().incr(key);
  if (used === 1) await redis().expire(key, limit.windowS);
  return used > limit.max;
}

export type IssueResult =
  | { ok: true; code: string; expiresAt: Date }
  | { ok: false; reason: "rate_limited"; scope: "number" | "user" };

/** A fresh code for this claim, replacing any earlier one. The caller sends
 *  it; the plaintext is never stored. */
export async function issueCode(claim: NumberClaim): Promise<IssueResult> {
  // The user's budget first, so someone who has run out cannot also spend
  // the number's — that would let them lock its real owner out.
  if (await overLimit(`${REDIS_PREFIX}:verify:rate:user:${claim.userId}`, CODES_PER_USER)) {
    return { ok: false, reason: "rate_limited", scope: "user" };
  }
  if (await overLimit(`${REDIS_PREFIX}:verify:rate:number:${numberRef(claim.digits)}`, CODES_PER_NUMBER)) {
    return { ok: false, reason: "rate_limited", scope: "number" };
  }
  const code = randomInt(0, 10 ** CODE_LENGTH)
    .toString()
    .padStart(CODE_LENGTH, "0");
  const key = challengeKey(claim);
  await redis()
    .multi()
    .del(key)
    .hset(key, { hash: codeHash(claim, code), attempts: "0", delivery: "sending" })
    .expire(key, CODE_TTL_S)
    .exec();
  return { ok: true, code, expiresAt: new Date(Date.now() + CODE_TTL_S * 1000) };
}

/** Drop a challenge whose code never reached the phone. */
export async function withdrawCode(claim: NumberClaim): Promise<void> {
  await redis()
    .del(challengeKey(claim))
    .catch(() => undefined);
}

export type CheckResult =
  | { outcome: "ok" }
  | { outcome: "expired" }
  | { outcome: "wrong"; attemptsLeft: number }
  | { outcome: "locked" };

/**
 * Is `code` the one sent for this claim? "ok" consumes the challenge.
 *
 * The attempt is counted before the code is compared, in one MULTI, so
 * parallel guesses cannot slip past the cap. A missing challenge (never
 * asked, expired, used, burned) is "expired"; the counter that call created
 * on the empty key is deleted again.
 */
export async function checkCode(claim: NumberClaim, code: string): Promise<CheckResult> {
  const key = challengeKey(claim);
  const replies = await redis().multi().hincrby(key, "attempts", 1).hget(key, "hash").exec();
  const attempts = Number(replies?.[0]?.[1] ?? Number.NaN);
  const stored = replies?.[1]?.[1];
  if (typeof stored !== "string" || !Number.isFinite(attempts)) {
    await redis().del(key);
    return { outcome: "expired" };
  }
  if (attempts > MAX_ATTEMPTS) {
    await redis().del(key);
    return { outcome: "locked" };
  }
  const expected = Buffer.from(stored);
  const given = Buffer.from(codeHash(claim, code));
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    if (attempts >= MAX_ATTEMPTS) {
      await redis().del(key);
      return { outcome: "locked" };
    }
    return { outcome: "wrong", attemptsLeft: MAX_ATTEMPTS - attempts };
  }
  // Single use: of requests racing in with the right code, only the one that
  // removes the hash gets to link. Deleting the key is not proof of that: a
  // check that came too late recreates the key by counting its attempt on it.
  const used = await redis().multi().hdel(key, "hash").del(key).exec();
  return used?.[0]?.[1] === 1 ? { outcome: "ok" } : { outcome: "expired" };
}

export interface CodeSender {
  plugin: AnyChannelPlugin;
  account: ChannelAccount;
  template: MessageTemplate;
}

export type FindSenderResult = { ok: true; sender: CodeSender } | { ok: false; reason: "no_business_number" };

/** The one authentication template every code goes out through (CONFIG). */
export function verificationTemplate(): MessageTemplate {
  return { ...CONFIG.whatsappVerificationTemplate };
}

/**
 * The account a code goes out from: a running org (business) number. Never a
 * personal number — its owner reads everything it sends, and may be the very
 * person trying to claim someone else's number.
 */
export async function findCodeSender(orgId: string): Promise<FindSenderResult> {
  for (const plugin of listChannels()) {
    if (plugin.accountScope !== "org" || !plugin.senderIdFromPhone || !plugin.sendAuthCode) continue;
    const account = (await listOrgAccounts(plugin.key, orgId)).map(toChannelAccount).find(isRunning);
    if (account) return { ok: true, sender: { plugin, account, template: verificationTemplate() } };
  }
  return { ok: false, reason: "no_business_number" };
}

export type SendResult = { ok: true; messageId: string | null } | { ok: false; error: string; code?: number };

/** Hand the code to the owning pod and wait for the messenger to accept it. */
export async function sendCode(sender: CodeSender, digits: string, code: string): Promise<SendResult> {
  const chatId = sender.plugin.senderIdFromPhone?.(`+${digits}`) ?? null;
  if (!chatId) return { ok: false, error: "That number can't be reached on WhatsApp." };
  const reply = await enqueueAndWait(sender.account.id, { kind: "auth-code", chatId, template: sender.template, code });
  if (!reply.ok) return { ok: false, error: reply.error, ...(reply.code !== undefined ? { code: reply.code } : {}) };
  return { ok: true, messageId: reply.ref?.messageId ?? null };
}

// ── delivery ──

/** Where a code is, as far as we know. "sending" until the messenger accepts
 *  it, "accepted" until a receipt says more. */
export type DeliveryState = "sending" | "accepted" | "sent" | "delivered" | "read" | "failed";

/** Receipts can arrive out of order; a later state never steps back. */
const RANK: Record<DeliveryState, number> = { sending: 0, accepted: 1, sent: 2, failed: 3, delivered: 4, read: 5 };

function messageKey(messageId: string): string {
  return `${REDIS_PREFIX}:verify:msg:${messageId}`;
}

function eventKey(challenge: string): string {
  return `${challenge}:evt`;
}

/** Wake anyone waiting on this challenge's status (waitForCodeStatus). */
async function announce(challenge: string): Promise<void> {
  await redis().multi().lpush(eventKey(challenge), "1").expire(eventKey(challenge), CODE_TTL_S).exec();
}

/** The messenger accepted the code: remember which message carries it, so
 *  its delivery receipt can find this challenge. */
export async function noteCodeAccepted(claim: NumberClaim, messageId: string | null): Promise<void> {
  const key = challengeKey(claim);
  const tx = redis().multi().hset(key, { delivery: "accepted" });
  if (messageId) tx.hset(key, { messageId }).set(messageKey(messageId), key, "EX", CODE_TTL_S);
  await tx.exec();
  await announce(key);
}

/**
 * A delivery receipt from the webhook. Only receipts for a verification
 * message do anything; every other message's receipt is ignored, as before.
 * Returns whether it belonged to a code.
 */
export async function recordCodeDelivery(status: DeliveryStatus): Promise<boolean> {
  const key = await redis().get(messageKey(status.messageId));
  if (!key) return false;
  const current = (await redis().hget(key, "delivery")) as DeliveryState | null;
  // The challenge is gone (used, expired, replaced by a newer code): nothing to tell.
  if (current === null) return true;
  if (RANK[status.status] <= RANK[current]) return true;
  await redis().hset(key, {
    delivery: status.status,
    ...(status.status === "failed" ? { error: describeDeliveryError(status.errorCode, status.errorTitle) } : {}),
  });
  await announce(key);
  return true;
}

export interface CodeStatus {
  state: DeliveryState | "none";
  /** Why it failed, in words a person can act on. */
  error?: string;
  expiresAt?: Date;
}

/** What we know about the code waiting for this claim. "none" when there is
 *  no live code (never asked, used, expired, burned). */
export async function codeStatus(claim: NumberClaim): Promise<CodeStatus> {
  const key = challengeKey(claim);
  const [fields, ttl] = await Promise.all([redis().hgetall(key), redis().ttl(key)]);
  if (!fields || !fields["hash"]) return { state: "none" };
  return {
    state: (fields["delivery"] as DeliveryState | undefined) ?? "accepted",
    ...(fields["error"] ? { error: fields["error"] } : {}),
    ...(ttl > 0 ? { expiresAt: new Date(Date.now() + ttl * 1000) } : {}),
  };
}

/**
 * The status once it differs from `known`, or the current one after
 * `timeoutS`. Waits on the receipt itself (a push from recordCodeDelivery),
 * so a page can show "delivered" the moment Meta says so without polling.
 */
export async function waitForCodeStatus(claim: NumberClaim, known: string, timeoutS: number): Promise<CodeStatus> {
  const deadline = Date.now() + timeoutS * 1000;
  for (;;) {
    const now = await codeStatus(claim);
    if (now.state !== known || now.state === "none") return now;
    const leftS = Math.ceil((deadline - Date.now()) / 1000);
    if (leftS <= 0) return now;
    // A wake-up can be stale (left by an earlier change nobody was waiting
    // for), so it only means "look again", never "something changed".
    if ((await waitForPush(eventKey(challengeKey(claim)), leftS)) === null) return codeStatus(claim);
  }
}

/**
 * Meta's error codes → what the person (or their admin) should do. Codes from
 * Meta's WhatsApp error-code reference; anything unlisted keeps Meta's own
 * words. The code is appended so support can look it up.
 */
export function describeDeliveryError(code: number | undefined, metaText?: string): string {
  const known: Record<number, string> = {
    131030: "This number isn't on the test number's recipient list. Add it in your Meta app (WhatsApp → API Setup → To), then send a new code.",
    131026: "WhatsApp couldn't deliver to this number. Check it is the number you use WhatsApp on, and that WhatsApp is up to date.",
    131049: "WhatsApp chose not to deliver this message right now. Try again later.",
    131056: "Too many messages to this number in a short time. Wait a few minutes and send a new code.",
    131047: "WhatsApp refused the message because the number hasn't messaged us recently. Ask an admin to check the verification template.",
    132000: "The verification template doesn't match what was sent. Ask an admin to check it is a copy-code authentication template.",
    132001: `WhatsApp has no approved authentication template named "${CONFIG.whatsappVerificationTemplate.name}" (${CONFIG.whatsappVerificationTemplate.language}) on this business number. Ask an admin to create it in WhatsApp Manager (Authentication, Copy code).`,
    132012: "The verification template doesn't match what was sent. Ask an admin to check it is a copy-code authentication template.",
    132015: "The verification template is paused. Ask an admin to check it in WhatsApp Manager.",
    132016: "The verification template is disabled. Ask an admin to check it in WhatsApp Manager.",
    190: "The business number's access token has expired or is invalid. Ask an admin to reconnect it.",
  };
  const text = (code !== undefined && known[code]) || (metaText ? `WhatsApp said: ${metaText}` : "WhatsApp didn't deliver the code.");
  return code !== undefined ? `${text} (code ${code})` : text;
}
