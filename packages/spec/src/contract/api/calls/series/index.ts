import { route } from '../../../../core/api-route.js';
import { derive } from '../../../../core/extractors.js';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { z } from 'zod';
import { CallRingNotification } from '../../../enums.js';
import { callInvitation } from '../schedule/index.js';

// ── Recurring series (/calls/series) ──

// RRULE must start with a valid FREQ; COUNT and UNTIL are allowed (the backend derives endsOn from them).
const RRULE_REQUIRED_PREFIX = /^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)/i;
const rruleMessage = 'RRULE must start with FREQ=DAILY|WEEKLY|MONTHLY|YEARLY';
const hhmm = (field: string) => z.string().regex(/^\d{2}:\d{2}$/, `${field} must be in HH:mm format`);

/** `/calls/series`. Key order is the mount order. */
export const series = route('/series', {
  /**
   * Create a recurring series and pre-create its instances for the next 60 days.
   * startTime / endTime are 24-hour HH:mm; startsOn / endsOn are epoch milliseconds.
   */
  create: {
    method: 'POST',
    path: '',
    body: z
      .object({
        title: z.string().min(1, 'Title is required').max(200, 'Title must be at most 200 characters'),
        /** Sealed (RecurringCallSeries.description); `rawLength` checks 1000. */
        description: unreadableString().optional(),
        channelId: z.string().optional(),
        targetUserIds: z.array(z.string()).optional(),
        callUpdatesChannel: z.string().optional(), // Explicit broadcast channel for summaries/action items
        timezone: z.string().min(1, 'Timezone is required'),
        recurrenceRule: z
          .string()
          .min(1, 'Recurrence rule is required')
          .refine((val) => RRULE_REQUIRED_PREFIX.test(val), rruleMessage),
        startTime: hhmm('startTime'),
        endTime: hhmm('endTime'),
        startsOn: z.number().refine((val) => val > Date.now() - 24 * 60 * 60 * 1000, 'startsOn must not be in the past'),
        endsOn: z.number().optional(),
        externalInvitees: z.array(z.string().email()).optional(),
        invitation: callInvitation.optional(),
        notifyParticipantsByEmail: z.boolean().optional(),
        // Pinned onto every instance of the series; see /calls/schedule's summaryTemplateId.
        summaryTemplateId: z.string().trim().min(1).optional(),
        // Stored on every series participant and copied onto each instance; see /calls/schedule.
        ringNotification: z.enum(CallRingNotification).optional(),
      })
      .refine(
        // A guest-only series has no channel or teammates; it is backed by the organizer's self-DM.
        (data) =>
          data.channelId ||
          (data.targetUserIds && data.targetUserIds.length > 0) ||
          (data.externalInvitees && data.externalInvitees.length > 0),
        'Either channelId, targetUserIds or externalInvitees is required',
      )
      .refine((data) => !data.endsOn || data.endsOn > data.startsOn, 'endsOn must be after startsOn')
      .refine((data) => data.startTime !== data.endTime, 'startTime and endTime must not be the same')
      .refine(
        (data) => !data.externalInvitees || data.externalInvitees.length === 0 || !!data.invitation,
        'invitation is required when externalInvitees is non-empty',
      ),
    sourceToDerived: { description: { rawLength: derive.rawLength } },
    response: z.object({ success: z.literal(true), seriesId: z.string(), channelId: z.string() }),
  },
  /**
   * Edit a series (title, recurrence, time, participants); every field is optional. Title and
   * time changes cascade to all SCHEDULED instances; a new recurrence rule regenerates them.
   */
  update: {
    method: 'POST',
    path: '/:seriesId/update',
    params: z.object({ seriesId: z.string().min(1) }),
    body: z
      .object({
        title: z.string().min(1, 'Title is required').max(200).optional(),
        recurrenceRule: z
          .string()
          .refine((val) => RRULE_REQUIRED_PREFIX.test(val), rruleMessage)
          .optional(),
        startTime: hhmm('startTime').optional(),
        endTime: hhmm('endTime').optional(),
        startsOn: z.number().optional(),
        endsOn: z.number().optional(),
        timezone: z.string().optional(),
        targetUserIds: z.array(z.string()).optional(),
        channelId: z.string().optional(),
        callUpdatesChannel: z.string().optional(),
        externalInvitees: z.array(z.string().email()).optional(),
        notifyParticipantsByEmail: z.boolean().optional(),
        // null clears the pinned template (back to LLM selection).
        summaryTemplateId: z.string().trim().min(1).nullable().optional(),
        // Applied to every internal participant; null turns ringing back on, omitted leaves it alone.
        ringNotification: z.enum(CallRingNotification).nullable().optional(),
      })
      .refine(
        (data) => !data.startTime || !data.endTime || data.startTime !== data.endTime,
        'startTime and endTime must not be the same',
      ),
    response: z.object({ success: z.literal(true), seriesId: z.string() }),
  },
  /**
   * Cancel an entire recurring series: every future SCHEDULED instance is marked CANCELLED and
   * the series too (organizer only). `notifyParticipantsByEmail=true` also emails the invitees.
   */
  cancel: {
    method: 'DELETE',
    path: '/:seriesId',
    params: z.object({ seriesId: z.string().min(1) }),
    query: z.object({ notifyParticipantsByEmail: z.string().optional() }),
    response: z.object({ success: z.literal(true), cancelledCalls: z.number() }),
  },
});
