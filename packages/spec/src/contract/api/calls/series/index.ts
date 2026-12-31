import { route } from '../../../../core/api-route.js';
import { derive } from '../../../../core/extractors.js';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { z } from 'zod';
import { CallRingNotification } from '../../../enums.js';
import { callTitleEditFacts } from '../call/index.js';
import { callExternalInvitees, callInvitation, callTargetUserIds } from '../schedule/index.js';

// ── Recurring series (/calls/series) ──

const MAX_SERIES_COUNT = 1000;
// The only RRULE parts allowed. No BYHOUR, BYMINUTE or BYSECOND, so a series has at most one call a day.
const RRULE_PARTS: Record<string, RegExp> = {
  FREQ: /^(DAILY|WEEKLY|MONTHLY|YEARLY)$/,
  INTERVAL: /^[1-9]\d{0,2}$/,
  BYDAY: /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)(,([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU))*$/,
  BYMONTHDAY: /^-?\d{1,2}(,-?\d{1,2})*$/,
  COUNT: /^[1-9]\d{0,3}$/,
  UNTIL: /^\d{8}(T\d{6}Z?)?$/,
};

/** FREQ first, then only RRULE_PARTS, each once (rrule lets a repeated part override the first). */
function isAllowedRRule(rule: string): boolean {
  const seen = new Set<string>();
  for (const part of rule.toUpperCase().split(';')) {
    const [key = '', value = '', ...rest] = part.split('=');
    if (rest.length > 0 || seen.has(key) || !Object.hasOwn(RRULE_PARTS, key) || !RRULE_PARTS[key]!.test(value)) return false;
    if (seen.size === 0 && key !== 'FREQ') return false;
    if (key === 'COUNT' && Number(value) > MAX_SERIES_COUNT) return false;
    seen.add(key);
  }
  return true;
}
const rruleMessage = `RRULE must start with FREQ=DAILY|WEEKLY|MONTHLY|YEARLY and may only add INTERVAL, BYDAY, BYMONTHDAY, UNTIL and COUNT (at most ${MAX_SERIES_COUNT}), each once`;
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
        /** UnreadableString (RecurringCallSeries.title): the handler checks not empty and at most 200 on facts. */
        title: unreadableString(),
        /** Sealed (RecurringCallSeries.description); `rawLength` checks 1000. */
        description: unreadableString().optional(),
        channelId: z.string().optional(),
        targetUserIds: callTargetUserIds.optional(),
        callUpdatesChannel: z.string().optional(), // Explicit broadcast channel for summaries/action items
        timezone: z.string().min(1, 'Timezone is required'),
        recurrenceRule: z
          .string()
          .min(1, 'Recurrence rule is required')
          .refine(isAllowedRRule, rruleMessage),
        startTime: hhmm('startTime'),
        endTime: hhmm('endTime'),
        startsOn: z.number().refine((val) => val > Date.now() - 24 * 60 * 60 * 1000, 'startsOn must not be in the past'),
        endsOn: z.number().optional(),
        externalInvitees: callExternalInvitees.optional(),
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
    sourceToDerived: {
      title: { textIsEmpty: derive.textIsEmpty, textLength: derive.textLength },
      description: { rawLength: derive.rawLength },
    },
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
        /** UnreadableString (RecurringCallSeries.title): checked on facts; its digest tells whether it changed. */
        title: unreadableString().optional(),
        recurrenceRule: z
          .string()
          .refine(isAllowedRRule, rruleMessage)
          .optional(),
        startTime: hhmm('startTime').optional(),
        endTime: hhmm('endTime').optional(),
        startsOn: z.number().optional(),
        endsOn: z.number().optional(),
        timezone: z.string().optional(),
        targetUserIds: callTargetUserIds.optional(),
        channelId: z.string().optional(),
        callUpdatesChannel: z.string().optional(),
        externalInvitees: callExternalInvitees.optional(),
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
    sourceToDerived: callTitleEditFacts,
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
