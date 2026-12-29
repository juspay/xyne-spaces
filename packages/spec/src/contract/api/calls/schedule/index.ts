import { route } from '../../../../core/api-route.js';
import { derive } from '../../../../core/extractors.js';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { z } from 'zod';
import { CallRingNotification } from '../../../enums.js';

// ── Scheduling a call (/calls/schedule) ──
// The bot routes (/apps/calls) reuse this body; their backend handler checks it with this contract.

/** Guests by email, each mailed from the platform's mailbox. */
export const callExternalInvitees = z.array(z.string().email()).max(50, 'At most 50 external invitees');
export const callTargetUserIds = z.array(z.string()).max(500, 'At most 500 invited members');

/** The external invitees' email. The organizer's name and email come from their user row, never from here. */
export const callInvitation = z.object({
  bodyHtml: z.string().min(1),
  // Organizer-supplied overrides for the rendered email header.
  // Date/time values are NOT accepted — they come from the scheduler —
  // but the timezone used to FORMAT them is the organizer's local zone.
  title: z.string().min(1).max(200).optional(),
  orgName: z.string().max(200).optional(),
  /** IANA timezone (e.g. "Asia/Kolkata") used to display the time in the email. */
  timezone: z.string().min(1).max(64).optional(),
});

/** `/calls/schedule`. */
export const schedule = route('/schedule', {
  /** Schedule a call for a future time (channel call, or a group call on a GROUP_DM). */
  create: {
    method: 'POST',
    path: '',
    body: z
      .object({
        /** UnreadableString (Call.title): the handler checks it is not empty on facts. */
        title: unreadableString(),
        startsAt: z.number().refine((val) => val > Date.now(), 'startsAt must be in the future'),
        endsAt: z.number(),
        channelId: z.string().optional(),
        targetUserIds: callTargetUserIds.optional(),
        callUpdatesChannel: z.string().optional(), // Explicit broadcast channel for summaries/action items
        conversationId: z.string().optional(), // Optional: for thread-initiated scheduled calls
        externalInvitees: callExternalInvitees.optional(),
        externalInviteDelivery: z.enum(['standalone', 'conversation_reply']).optional(),
        invitation: callInvitation.optional(),
        notifyParticipantsByEmail: z.boolean().optional(),
        // Pins the detailed-summary template so no LLM template selection runs for this call.
        summaryTemplateId: z.string().trim().min(1).optional(),
        // DISABLED stops participants ringing when the call starts. Omitted is stored as null, which rings.
        ringNotification: z.enum(CallRingNotification).optional(),
      })
      .refine(
        // A guest-only call has no channel or teammates; it is backed by the organizer's self-DM.
        (data) =>
          data.channelId ||
          (data.targetUserIds && data.targetUserIds.length > 0) ||
          (data.externalInvitees && data.externalInvitees.length > 0),
        'Either channelId, targetUserIds or externalInvitees is required',
      )
      .refine((data) => data.startsAt < data.endsAt, 'endsAt must be after startsAt')
      .refine(
        (data) => !data.externalInvitees || data.externalInvitees.length === 0 || !!data.invitation,
        'invitation is required when externalInvitees is non-empty',
      )
      .refine(
        (data) => data.externalInviteDelivery !== 'conversation_reply' || !!data.conversationId,
        'conversationId is required when externalInviteDelivery is conversation_reply',
      ),
    sourceToDerived: { title: { textIsEmpty: derive.textIsEmpty } },
    response: z.object({
      success: z.literal(true),
      callId: z.string(),
      externalId: z.string(),
      channelId: z.string(),
    }),
  },
});
