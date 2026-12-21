/**
 * Google Calendar → Calls Store
 *
 * Receives raw GCalEvent objects (already fetched by the sync queue) and
 * upserts them into the `calls` table so they are visible in the calendar view.
 * No CallParticipant rows are created — attendees are stored in metadata
 * and shown directly in the UI.
 */

import { joinTextTemplate, type UnreadableString } from '@xyne/spec';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import { logger } from '@/utils/logger';
import { type Prisma } from '@prisma/client';
import { CallOrigin, CallStatus, CallType } from '@xyne/shared';
import { repositories } from '@/database/repositories';
import { MAX_CALENDAR_EVENTS_PER_SYNC } from '@/services/calendarSyncConfig';
import { isXyneOriginatedEvent } from '@/services/calendarEventPayload';
import {
  buildCalendarExternalId,
  buildCalendarExternalIdPrefix,
  normalizeCalendarOwnerEmail,
  upsertExternalCalendarCall,
  cancelRemovedExternalCalendarCalls,
  type CalendarOrganizer,
  type CalendarSyncTimeRange,
} from './calendarCallStore.utils';

const TAG = '[CALENDAR_SYNC][GOOGLE][STORE]';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface GCalDateTime {
  dateTime?: string;
  date?: string;
  timeZone?: string;
}

export interface GCalAttendee {
  email?: string;
  responseStatus?: string;
  self?: boolean;
}

/**
 * An event as googleCalendarApi reads it through the egress gateway: its title and description are
 * sealed (stored as Call.title / Call.description as they are), everything else is facts. Names
 * and the location are not read: attendees are shown by email.
 */
export interface GCalEvent {
  id?: string;
  etag?: string;
  summary?: UnreadableString;
  description?: UnreadableString;
  /** The description's URLs (plain and in `href`), as facts: whether it carries the Xyne link. */
  descriptionUrls?: string[];
  /** Whether the description is absent or empty. */
  descriptionIsEmpty?: boolean;
  start?: GCalDateTime;
  end?: GCalDateTime;
  status?: string;
  eventType?: string;
  /**
   * Present on expanded recurring instances. Because all fetches use
   * singleEvents=true, each occurrence intentionally keeps its own event.id,
   * Call row, and Xyne room rather than mutating the series master.
   */
  recurringEventId?: string;
  htmlLink?: string;
  organizer?: { email?: string; self?: boolean };
  attendees?: GCalAttendee[];
  hangoutLink?: string;
  conferenceData?: {
    entryPoints?: { uri?: string; entryPointType?: string }[];
  };
  extendedProperties?: {
    private?: Record<string, string>;
    /** Unlike `private`, present on every attendee's copy of the event. */
    shared?: Record<string, string>;
  };
}

// ─── Mapping helpers ──────────────────────────────────────────────────────────

function parseGCalDateTime(dt?: GCalDateTime): Date | undefined {
  if (!dt) return undefined;
  const raw = dt.dateTime ?? dt.date;
  if (!raw) return undefined;
  const d = new Date(raw);
  return isNaN(d.getTime()) ? undefined : d;
}

function isNonMeetingEvent(event: GCalEvent): boolean {
  return !!event.eventType && event.eventType !== 'default';
}

function resolveRoomLink(event: GCalEvent): string | undefined {
  // Xyne Call Link Auto-Injection: once an event has been patched, the private
  // xyneRoomLink property is the canonical URL for the parallel Call record,
  // used for summary posting/post-call workflows regardless of whether the
  // Calendar conference entry itself was replaced (internal-only) or left
  // untouched (external-participant, Xyne link lives in the description only).
  const xyneRoomLink = event.extendedProperties?.private?.xyneRoomLink;
  if (event.extendedProperties?.private?.xyneManaged === 'true' && xyneRoomLink) {
    return xyneRoomLink;
  }
  if (event.hangoutLink) return event.hangoutLink;
  const videoEntry = event.conferenceData?.entryPoints?.find((e) => e.entryPointType === 'video');
  if (videoEntry?.uri) return videoEntry.uri;
  return event.htmlLink;
}

/**
 * Withdraws the calendar-origin copy of a pushed call, stored by a sync that
 * ran while the event was marked on the organizer's copy only. Only a
 * still-scheduled row is touched; one that was joined has history of its own.
 */
async function cancelDuplicateOfPushedCall(externalId: string): Promise<void> {
  const duplicate = await repositories.calls.findByExternalId(externalId);
  if (duplicate?.callOrigin !== CallOrigin.GOOGLE_CALENDAR) return;
  if (duplicate.status !== CallStatus.SCHEDULED) return;

  await repositories.calls.cancelByIds([duplicate.id]);
  logger.info(`${TAG} Cancelled calendar-origin duplicate of a pushed call`, { externalId });
}

// ─── Public API ───────────────────────────────────────────────────────────────

/** The stored description: the event's, tags removed, cut to 2000 characters (compose joinText). */
async function composeDescription(description: UnreadableString, workspaceId: string): Promise<UnreadableString | undefined> {
  const result = await composeSafe(
    { template: joinTextTemplate, inputs: { parts: [{ sealed: description, steps: ['stripTags'], maxLength: 2000 }] } },
    { workspaceId },
  );
  return result.unchanged ? undefined : result.value;
}

export async function storeGCalEventAsCall(
  event: GCalEvent,
  userId: string,
  userEmail: string,
  workspaceId: string
): Promise<void> {
  if (!event.id) return;

  if (isNonMeetingEvent(event)) return;

  const externalId = buildCalendarExternalId('google', userId, event.id);

  // Xyne's own outbound mirror of a call scheduled inside Xyne. The Call row
  // already exists and Xyne owns it; storing this event too would produce a
  // second, calendar-origin duplicate of the same meeting.
  if (isXyneOriginatedEvent(event.extendedProperties)) {
    await cancelDuplicateOfPushedCall(externalId);
    return;
  }

  const now = new Date();
  const calendarOwnerEmail = normalizeCalendarOwnerEmail(userEmail);
  const startsAt = parseGCalDateTime(event.start);
  const endsAt = parseGCalDateTime(event.end);
  const roomLink = resolveRoomLink(event);
  const status = event.status === 'cancelled' ? CallStatus.CANCELLED : CallStatus.SCHEDULED;
  const organizerEmail = event.organizer?.email;

  const organizer: CalendarOrganizer | null = event.organizer
    ? {
        ...(event.organizer.email !== undefined && { email: event.organizer.email }),
        ...(event.organizer.self !== undefined && { self: event.organizer.self }),
      }
    : null;

  const attendees = (event.attendees ?? []).filter(
    (a) => !organizerEmail || a.email !== organizerEmail
  );

  const xyneManaged = event.extendedProperties?.private?.xyneManaged === 'true';

  await upsertExternalCalendarCall(
    {
      externalId,
      title: event.summary ?? '(No title)',
      // Tags removed, cut to 2000 characters: built by compose, as the description is sealed.
      description:
        event.description && !event.descriptionIsEmpty
          ? await composeDescription(event.description, workspaceId)
          : undefined,
      createdByUserId: userId,
      callType: roomLink ? CallType.VIDEO : CallType.AUDIO,
      callOrigin: CallOrigin.GOOGLE_CALENDAR,
      status,
      roomLink,
      startsAt,
      endsAt,
      timezone: event.start?.timeZone ?? 'UTC',
      xyneManaged,
      channelId: xyneManaged ? (event.extendedProperties?.private?.xyneChannelId ?? null) : null,
      metadata: {
        provider: 'google',
        calendarOwnerEmail,
        googleEventId: event.id,
        htmlLink: event.htmlLink ?? null,
        organizer: organizer as Prisma.InputJsonObject | null,
        attendees: attendees as unknown as Prisma.InputJsonArray,
      } satisfies Prisma.InputJsonObject,
    },
    now
  );
}

export async function storeGCalEventsAsCallsForUser(
  events: GCalEvent[],
  userId: string,
  userEmail: string,
  workspaceId: string,
  options?: { isFullSync?: boolean; timeRange?: CalendarSyncTimeRange; skipCancelRemoved?: boolean }
): Promise<void> {
  const isFullSync = options?.isFullSync ?? false;
  const eventsToStore = events.slice(0, MAX_CALENDAR_EVENTS_PER_SYNC);
  const hitStoreCap = eventsToStore.length < events.length;

  if (hitStoreCap) {
    logger.warn(
      `${TAG} Capping store batch for ${userEmail}: ${events.length} -> ${eventsToStore.length}`
    );
  }

  logger.info(
    `${TAG} Storing ${eventsToStore.length} event(s) for ${userEmail} (fullSync=${isFullSync})`,
    {
      userId,
      eventCount: eventsToStore.length,
      isFullSync,
    }
  );

  for (const event of eventsToStore) {
    try {
      await storeGCalEventAsCall(event, userId, userEmail, workspaceId);
    } catch (err) {
      logger.error(
        `${TAG} Failed to store event ${event.id ?? '(no id)'} for ${userEmail}:`,
        err instanceof Error ? err.message : err
      );
    }
  }

  if (isFullSync && !options?.skipCancelRemoved && !hitStoreCap) {
    const externalIdPrefix = buildCalendarExternalIdPrefix('google', userId);
    const fetchedExternalIds = new Set(
      eventsToStore
        .filter((e) => e.id && !isNonMeetingEvent(e))
        .map((e) => buildCalendarExternalId('google', userId, e.id!))
    );
    await cancelRemovedExternalCalendarCalls(
      externalIdPrefix,
      CallOrigin.GOOGLE_CALENDAR,
      fetchedExternalIds,
      TAG,
      options?.timeRange
    );
  } else if (isFullSync && options?.skipCancelRemoved) {
    logger.warn(
      `${TAG} Skipping removed-event cancellation because sync result was truncated upstream`
    );
  } else if (isFullSync && hitStoreCap) {
    logger.warn(`${TAG} Skipping removed-event cancellation because store batch hit cap`);
  }
}
