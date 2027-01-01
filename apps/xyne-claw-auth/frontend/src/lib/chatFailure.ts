// What the chat shows when a message fails: a sentence the user can act on, never an empty bubble.
import { HttpError, PASSKEY_SETUP_FAILURES } from "./device";
import type { ChatReply } from "./api";

export const PASSKEYS_UNSUPPORTED = "This browser can't use passkeys, which Claw needs. Use Chrome, Safari or Edge with Touch ID, Windows Hello or a security key.";

/** Device and passkey refusals (lib/device.ts, claw-auth /devices, the data plane), in words. */
const REASONS: Record<string, string> = {
  ...PASSKEY_SETUP_FAILURES,
  "passkey-cancelled": "The passkey prompt was cancelled or timed out. Send again to retry.",
  "passkeys-unsupported": PASSKEYS_UNSUPPORTED,
  "sign-in-again": "Sign in to Spaces again to set up your passkey, then try again.",
  "device-not-approved": "This browser isn't approved yet. Send again to approve it with your passkey.",
  "bound-to-another-person": "This Claw account is linked to a different Spaces person, so a passkey can't be added. Ask your admin.",
  "no-passkey": "You don't have a passkey yet. Send again to set one up.",
  "device-unknown": "This browser's approval has expired or was revoked. Send again to approve it with your passkey.",
  "not-an-org-admin": "Only an org admin can do this. An existing one can add you on the Organization page.",
  "too-many-entries": "The list is full (200 entries). Remove one first, or use *@domain for everyone there.",
  "bad-entry": "That isn't an email address or *@domain.",
  "repo-owner-not-yours": "One of these repositories belongs to an owner that isn't linked to your organization. Ask the platform team to link it.",
  "bad-target": "The profile, template or a repository isn't written the way it's kept. Check each one.",
  "unknown-profile": "There is no sandbox profile with that name in your organization. Check the name, or create the profile first.",
  "profile-mismatch": "The template or repositories differ from the profile's own. They must match exactly.",
  "too-many": "The list is full (100 profiles). Remove one first.",
  "signature-expired": "The approval for this message expired. Send again.",
};

/** What to show when a passkey step failed: nothing when the user closed the prompt. */
export function passkeyFailureText(err: unknown, fallback: string): string | null {
  if (!(err instanceof HttpError)) return fallback;
  return err.reason === "passkey-cancelled" ? null : (REASONS[err.reason] ?? fallback);
}

/** The message for a send that threw. */
export function sendFailureText(err: unknown): string {
  if (err instanceof HttpError) return REASONS[err.reason] ?? `Couldn't send (${err.reason}). Try again.`;
  const message = err instanceof Error ? err.message : String(err);
  return `Couldn't send: ${message.replace(/\.$/, "")}. Try again.`;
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
