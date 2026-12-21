// What the chat shows when a message fails: a sentence the user can act on, never an empty bubble.
import { HttpError } from "./device";
import type { ChatReply } from "./api";

/** Device and passkey refusals (lib/device.ts, claw-auth /devices, the data plane), in words. */
const REASONS: Record<string, string> = {
  "passkey-cancelled": "The passkey prompt was cancelled or timed out. Send again to retry.",
  "passkeys-unsupported": "This browser can't use passkeys, which Claw needs to send messages. Use Chrome, Safari or Edge with Touch ID, Windows Hello or a security key.",
  "sign-in-again": "Sign in to Spaces again to set up your passkey, then send again.",
  "device-not-approved": "This browser isn't approved yet. Send again to approve it with your passkey.",
  "bound-to-another-person": "This Claw account is linked to a different Spaces person, so a passkey can't be added. Ask your admin.",
  "no-passkey": "You don't have a passkey yet. Send again to set one up.",
  "device-unknown": "This browser's approval has expired or was revoked. Send again to approve it with your passkey.",
  "signature-expired": "The approval for this message expired. Send again.",
};

/** The message for a send that threw. */
export function sendFailureText(err: unknown): string {
  if (err instanceof HttpError) return REASONS[err.reason] ?? `Couldn't send (${err.reason}). Try again.`;
  const message = err instanceof Error ? err.message : String(err);
  return `Couldn't send: ${message}. Try again.`;
}

/**
 * The finished message for a run's reply: an error when the run failed or came back with
 * nothing at all (no text, file or action to approve), so the user sees that it failed.
 */
export function replyOutcome(reply: ChatReply, current: string): { content: string; status: "complete" | "error" } {
  const content = reply.content || current;
  const failed = reply.status === "failed" || reply.status === "error";
  const nothing = !content.trim() && !reply.attachments?.length && !reply.pendingActions?.length;
  if (!failed && !nothing) return { content, status: "complete" };
  return {
    content: content.trim() || "No reply came back from the agent. Try again, or open “Debug this response” to see what happened.",
    status: "error",
  };
}

/** Why a sealed turn didn't start (claw-auth's `errorCode` on the failed reply), in words. */
const START_FAILURES: Record<string, string> = {
  "task-seal-refused": "This message couldn't be sent: its encryption wasn't accepted. Reload the page and send it again.",
  "intake-key-changed": "This message couldn't be sent: the encryption key changed while sending. Send it again.",
  "plain-task-required": "This message couldn't be sent to a run on your own device. Send it again.",
};

/** The message for a turn that failed to start with `errorCode`; none for a code that has its own text from the server. */
export function startFailureText(errorCode: string): string | undefined {
  return START_FAILURES[errorCode];
}
