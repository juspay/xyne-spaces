import { CallOrigin } from '@xyne/shared';

/** The Google Meet code the bot can join, from a pasted link or a bare code (mirrors the backend). */
const MEET_LINK =
  /^(?:https?:\/\/)?meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})\/?(?:[?#].*)?$/i;
const MEET_CODE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/i;

/** Whether the text is a Google Meet link (or code) Xyne Automatic can join. */
export function looksLikeMeetingLink(text: string): boolean {
  const trimmed = text.trim();
  return MEET_LINK.test(trimmed) || MEET_CODE.test(trimmed);
}

type NotetakerCarrier = { callOrigin?: string | null; metadata?: unknown };

/** A call someone made by sending Xyne Automatic into a Google Meet by its link. */
export function isMeetNotetakerCall(call: NotetakerCarrier | null | undefined): boolean {
  return call?.callOrigin === CallOrigin.MEET_LINK;
}

/**
 * The title a notetaker call shows until its AI title arrives: "Google Meet (abc-defg-hij)".
 * Null for any other call, and for one whose title is set.
 */
export function meetNotetakerFallbackTitle(
  call: (NotetakerCarrier & { title?: string | null; roomLink?: string | null }) | null | undefined,
): string | null {
  if (!call || !isMeetNotetakerCall(call) || call.title) return null;
  const code = /meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})/i.exec(call.roomLink ?? '')?.[1];
  return code ? `Google Meet (${code})` : 'Google Meet';
}

function meetBotOf(call: NotetakerCarrier): { status?: string; reason?: string | null } | null {
  const metadata = call.metadata;
  if (!metadata || typeof metadata !== 'object') return null;
  const meetBot = (metadata as Record<string, unknown>)['meetBot'];
  return meetBot && typeof meetBot === 'object'
    ? (meetBot as { status?: string; reason?: string | null })
    : null;
}

// Keyed by the reason codes the bot reports (snake_case).
const FAILURE_REASONS = new Map<string, string>([
  ['sso_failed', "the bot couldn't sign in to Google"],
  ['not_signed_in', "the bot couldn't sign in to Google"],
  ['blocked', 'Google blocked the bot'],
  ['denied', 'the host denied it'],
  ['not_admitted', 'nobody admitted it'],
  ['waiting_room_timeout', 'nobody admitted it'],
  ['meeting_not_found', "the meeting doesn't exist"],
  ['bot_busy', 'all bots were busy'],
  ['bot_unreachable', 'the bot is unavailable'],
  ['bot_restarted', 'the bot restarted'],
]);

/** One-line notetaker progress for a notetaker call, or null for any other call. */
export function meetNotetakerStatusText(call: NotetakerCarrier | null | undefined): string | null {
  if (!call || !isMeetNotetakerCall(call)) return null;
  const meetBot = meetBotOf(call);
  switch (meetBot?.status) {
    case 'requested':
    case 'joining':
      return 'Xyne Automatic is joining…';
    case 'waiting_room':
      return 'Waiting to be admitted';
    case 'in_call':
      return 'Xyne Automatic is taking notes';
    case 'failed': {
      const reason = meetBot.reason ? FAILURE_REASONS.get(meetBot.reason) : undefined;
      return reason ? `Couldn't join: ${reason}` : "Xyne Automatic couldn't join";
    }
    case 'ended':
      return 'Notes taken by Xyne Automatic';
    default:
      return null;
  }
}

/**
 * Whether a call has a sealed (end-to-end encrypted) transcript, from its metadata: the
 * pipeline counts a sealed transcript's entries (sealedTranscriptEntryCount), and a Meet the
 * bot attended points at the bot's sealed transcript (meetBotTranscriptFrom). Either way the
 * transcript opens in the browser (GET /calls/:callId/sealed-transcript).
 */
export function hasSealedTranscript(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false;
  const { sealedTranscriptEntryCount, meetBotTranscriptFrom } = metadata as Record<string, unknown>;
  return (
    (typeof sealedTranscriptEntryCount === 'number' && sealedTranscriptEntryCount > 0) ||
    (typeof meetBotTranscriptFrom === 'string' && meetBotTranscriptFrom.length > 0)
  );
}

/**
 * How many Google Meet chat messages Xyne Automatic captured for a call (metadata.meetChatCount,
 * set when the meeting's chat is delivered to it); 0 when none. The messages themselves open in
 * the browser (GET /calls/:callId/meet-chat), never from the call's metadata.
 */
export function meetChatCount(metadata: unknown): number {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return 0;
  const { meetChatCount: count, meetChatFrom } = metadata as Record<string, unknown>;
  if (typeof meetChatFrom !== 'string' || !meetChatFrom) return 0;
  return typeof count === 'number' && Number.isFinite(count) && count > 0 ? count : 0;
}
