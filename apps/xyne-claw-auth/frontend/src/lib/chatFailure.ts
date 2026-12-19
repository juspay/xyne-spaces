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
  "challenge-not-bound": "What your passkey would have approved is not this browser, so nothing was approved. Send again; if it happens again, tell whoever runs Claw.",
};

/** The same for an admin action that asks for the passkey (the admin page): nothing is sent there, so the words differ. */
const ADMIN_REASONS: Record<string, string> = {
  "passkey-cancelled": "The passkey prompt was cancelled or timed out. Nothing changed.",
  "passkeys-unsupported": "This browser can't use passkeys. Use Chrome, Safari or Edge with Touch ID, Windows Hello or a security key.",
  "sign-in-again": "Setting up your first passkey needs a recent sign-in. Sign in to Spaces again, then try again.",
  "bound-to-another-person": "This Claw account is linked to a different Spaces person, so a passkey can't be added.",
  "challenge-not-bound": "What your passkey would have approved is not what you asked for, so nothing was approved. Try again; if it happens again, tell whoever runs Claw.",
};

/** Why an admin action's passkey was not given, or null when that isn't why it failed. */
export function adminPasskeyFailureText(err: unknown): string | null {
  if (!(err instanceof HttpError)) return null;
  return ADMIN_REASONS[err.reason] ?? `Couldn't ask for your passkey (${err.reason}). Nothing changed.`;
}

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
