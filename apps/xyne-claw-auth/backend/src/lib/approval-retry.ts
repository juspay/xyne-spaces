/**
 * A mention the data plane refused for want of the sender's approval (start-run
 * RUN_APPROVAL_REQUIRED): no passkey yet, this browser not approved, or the approval ran out while the
 * message waited in the queue. Kept here under a
 * single-use token, which the agent's reply names in its `clawApproval` metadata. The sender's
 * dashboard registers or approves their passkey from that reply, signs a run for the same
 * conversation and sends the token back (routes/approval-retry.ts); the run starts then, as
 * theirs, with that signature.
 *
 * Only what a capacity retry keeps (RetryRedispatch), with the message the sender's browser signs
 * at the card (`message`, its Spaces id). Of its attachments only /record-skill's recordings carry
 * over, as references (`recordingRefs`).
 * With it, the session context the mention would have run with (where to post its answer), saved
 * for the new run's session when it starts.
 */
import { randomUUID } from "node:crypto";
import { redisService } from "../redis.js";
import { readNote, signNote } from "./session-note.js";
import type { RetryRedispatch } from "../queue/provider-retry-worker.js";
import type { SessionContext } from "./session-context.js";

/** start-run's error when the data plane refused the run for want of the user's approval. */
export const RUN_APPROVAL_REQUIRED = "approval-required";
/** start-run's error when the data plane refused Spaces' note for an agent's own run: no retry changes that. */
export const OWN_RUN_NOTE_REFUSED = "Spaces' note for this agent run is missing or no longer valid";

const PREFIX = "sealed:approval-retry:";
/** Long enough to set up a passkey later in the day; the signature itself is made at the click. */
const TTL_SECONDS = 24 * 60 * 60;

export type ApprovalRetry = Omit<RetryRedispatch, "runApproval" | "spacesAgent">;

/**
 * The agent's reply to a mention the data plane refused for want of the sender's approval.
 * `passkey`: they have one, so their browser only has to approve this run (the dashboard's button
 * says "Approve and run"); otherwise they set one up first. `retry`: the reply carries the
 * button (a kept ApprovalRetry); without it they send the message again.
 */
export function runApprovalNotice(a: { passkey: boolean; retry: boolean; settingsUrl: string }): string {
  if (a.passkey) {
    return a.retry
      ? "Approve this run from your browser and I'll pick up your message."
      : "Approve this run from your browser: send your message again from Spaces in a browser you use with Claw.";
  }
  return a.retry
    ? "A passkey is required before I can run for you. Set it up below and I'll pick up your message."
    : `A passkey is required before I can run for you. Set it up in [Claw settings](${a.settingsUrl}), then mention me again.`;
}

interface Kept {
  retry: ApprovalRetry;
  context?: SessionContext;
}

/** Keep `retry` (and the context it runs in); the token to name in the agent's reply. */
export async function keepApprovalRetry(retry: ApprovalRetry, context?: SessionContext): Promise<string> {
  const token = randomUUID();
  await put(token, { retry, ...(context ? { context } : {}) });
  return token;
}

async function put(token: string, kept: Kept): Promise<void> {
  await redisService.getConnection().set(`${PREFIX}${token}`, signNote(`${PREFIX}${token}`, kept), "EX", TTL_SECONDS);
}

/**
 * The run kept under `token`, once, for its sender only (`senderIds`: all of the caller's ids).
 * Another user's call leaves it in place for the sender.
 */
export async function takeApprovalRetry(token: string, senderIds: readonly string[]): Promise<Kept | undefined> {
  const conn = redisService.getConnection();
  const kept = readNote<Kept>(`${PREFIX}${token}`, await conn.get(`${PREFIX}${token}`));
  if (!kept || !senderIds.includes(kept.retry.userId)) return undefined;
  // Single use: only the call that deletes it starts the run.
  return (await conn.del(`${PREFIX}${token}`)) === 1 ? kept : undefined;
}

/** Put back what takeApprovalRetry returned when the run then couldn't start, so the sender can try again. */
export async function returnApprovalRetry(token: string, kept: Kept): Promise<void> {
  await put(token, kept);
}
