/**
 * Outbound Google Calendar Push (Xyne → Calendar)
 *
 * The mirror image of the inbound calendar sync. A call scheduled inside Xyne
 * exists only in Xyne, so it never appears on anyone's calendar — people don't
 * join a pre-scheduled call they were never blocked out for. This service
 * writes such a call onto the ORGANIZER's primary Google Calendar with every
 * participant as an attendee, so Google fans the invite out to internal
 * members and external invitees alike, including people who never connected
 * Xyne.
 *
 * Reconciliation, not commands: `syncCallToGoogleCalendar(callId)` reads the
 * call's current state and makes Google match it, so the same job is safe to
 * run on create, on edit, on cancel, and on retry.
 *   SCHEDULED   → create the event, or patch the one already pushed; if the
 *                 call has changed owner since, move it from the previous
 *                 organizer's calendar to the new one
 *   CANCELLED   → delete the event and forget its id
 *   ACTIVE/ENDED→ leave Google alone; the meeting is happening or happened,
 *                 and yanking it off calendars mid-call helps nobody
 *
 * Gating (PRD "whoever has an active source"): the organizer must have an
 * ACTIVE Google calendar ExternalSource. No source means no push and no error
 * — the call still lives in Xyne exactly as it does today.
 *
 * Only Xyne-native calls are pushed. A call whose origin is already a calendar
 * (GOOGLE_CALENDAR / MICROSOFT_CALENDAR) came FROM that calendar; pushing it
 * back would duplicate the event it was derived from.
 */

import { AuthProvider, CallOrigin, CallStatus } from '@xyne/shared';
import { derive, joinTextTemplate } from '@xyne/spec';
import { readRowFacts } from '@/database/readFacts';
import { repositories } from '@/database/repositories';
import type {
  CallMetadata,
  GoogleCalendarPushState,
} from '@/database/repositories/callRepository';
import { getCalendarCredentialsBySourceId } from '@/services/calendarTokenRefresh';
import {
  deleteGoogleEvent,
  writeGoogleEventSealed,
  GoogleCalendarEventGoneError,
} from '@/services/googleCalendarApi';
import { buildGoogleEventBody, hashEventBody, joinBlock } from '@/services/calendarEventPayload';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import { normalizeCalendarOwnerEmail } from '@/services/calendarCallStore.utils';
import { runWithScopeParent } from '@/services/scopeContext';
import { syncCallToGoogleCalendarAsCreator } from '@/bypassAcl/callServices';
import { buildCallInviteUrl } from '@/utils/urlUtils';
import { logger } from '@/utils/logger';

const TAG = '[CALENDAR_PUSH][GOOGLE]';

/** Origins that Xyne owns end-to-end, and may therefore mirror outward. */
const PUSHABLE_ORIGINS = new Set<string>([CallOrigin.CHANNEL, CallOrigin.CONVERSATION]);

/**
 * Attendees for the invite: every internal participant plus every external
 * invitee, minus the organizer (Google puts them on the event as its owner).
 * Deduped case-insensitively so a member invited both by channel membership
 * and by email address is not listed twice.
 */
async function resolveAttendeeEmails(callId: string, organizerEmail: string): Promise<string[]> {
  const [participants, externalEmails] = await Promise.all([
    repositories.calls.findParticipants(callId),
    repositories.calls.findExternalInviteeEmails(callId),
  ]);

  const internalUsers = await repositories.users.getEmailsByIds(
    participants.map((p) => p.userId),
  );

  const organizer = normalizeCalendarOwnerEmail(organizerEmail);
  const seen = new Set<string>([organizer]);
  const attendees: string[] = [];

  for (const email of [...internalUsers.map((u) => u.email), ...externalEmails]) {
    const normalized = normalizeCalendarOwnerEmail(email);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    attendees.push(normalized);
  }

  // Sorted so an unchanged guest list always produces the same event body,
  // and therefore the same content hash, whatever order the rows came back in.
  return attendees.sort();
}

/**
 * The organizer's ACTIVE Google calendar connection, with a fresh access
 * token. Null when they never connected, disconnected, or the source was
 * deactivated by a permanent auth failure — all of which mean "don't push".
 */
async function resolveOrganizerCredentials(organizerUserId: string) {
  const source = await repositories.externalSources.findCalendarSourceByOwner(
    organizerUserId,
    'GOOGLE',
  );

  if (!source) return null;
  if (!source.isActive) {
    logger.info(`${TAG} Organizer's Google calendar source is inactive; skipping push`, {
      organizerUserId,
      sourceId: source.id,
    });
    return null;
  }

  const credentials = await getCalendarCredentialsBySourceId(source.id, AuthProvider.GOOGLE);
  if (!credentials) {
    logger.warn(`${TAG} No usable Google credentials for organizer; skipping push`, {
      organizerUserId,
      sourceId: source.id,
    });
    return null;
  }

  return { sourceId: source.id, credentials };
}

/**
 * Remove the mirrored event, then forget it so a later re-push starts clean.
 * Goes through `pushState.organizerUserId` — the account whose calendar holds the
 * event, which after an ownership change is no longer the call's owner. Returns
 * false when that account has no live connection and the event was left in place.
 */
async function removePushedEvent(
  callId: string,
  callExternalId: string,
  pushState: GoogleCalendarPushState,
): Promise<boolean> {
  const resolved = await resolveOrganizerCredentials(pushState.organizerUserId);

  if (!resolved) {
    // Without a live connection the event cannot be withdrawn from Google.
    // Keep the stored id: if the organizer reconnects, the next sync for this
    // call still knows which event to delete.
    logger.warn(`${TAG} Cannot delete pushed event — organizer has no active source`, {
      callId: callExternalId,
      eventId: pushState.eventId,
      organizerUserId: pushState.organizerUserId,
    });
    return false;
  }

  // sendUpdates:'none' — Xyne notifies participants itself; Google must not
  // also email a cancellation for a call that was cancelled inside Xyne.
  await runWithScopeParent({ kind: 'source', id: resolved.credentials.sourceId }, () =>
    deleteGoogleEvent(resolved.credentials.accessToken, pushState.eventId, {
      sendUpdates: 'none',
      workspaceId: resolved.credentials.workspaceId,
    }),
  );
  await repositories.calls.setGoogleCalendarPushState(callId, null);

  logger.info(`${TAG} Deleted pushed event`, { callId: callExternalId, eventId: pushState.eventId });
  return true;
}

/**
 * Reconciles one pushable call against the organizer's Google calendar. Runs only under the
 * organizer's tenant scope — reach it through syncCallToGoogleCalendarAsCreator (bypassAcl/callServices).
 */
export type CalendarPushCall = NonNullable<Awaited<ReturnType<typeof repositories.calls.findForCalendarPush>>>;

export async function pushCallToCalendar(call: CalendarPushCall): Promise<void> {
  const pushState = (call.metadata as CallMetadata | null)?.googleCalendarPush ?? null;

  if (call.status === CallStatus.CANCELLED) {
    if (pushState) await removePushedEvent(call.id, call.externalId, pushState);
    return;
  }

  // Only a still-scheduled call is written or rewritten. Once it is live or
  // over, the calendar entry stays exactly as the attendees last saw it.
  if (call.status !== CallStatus.SCHEDULED) return;

  if (!call.startsAt || !call.endsAt) {
    logger.info(`${TAG} Call has no start/end; nothing to put on a calendar`, { callId: call.externalId });
    return;
  }

  const organizer = await repositories.users.findById(call.createdByUserId);
  if (!organizer?.email) {
    logger.warn(`${TAG} Organizer has no email; skipping push`, {
      callId: call.externalId,
      organizerUserId: call.createdByUserId,
    });
    return;
  }

  // Checked before any hand-over below: if the current owner cannot push, the
  // previous owner's event stays put rather than vanishing from every calendar.
  const resolved = await resolveOrganizerCredentials(call.createdByUserId);
  if (!resolved) return;

  // Ownership moved (calls admin panel) since the last push. Only the previous
  // organizer's account can touch their event, and patching it with the new
  // owner's token would miss and create a second copy, so withdraw it first and
  // push fresh under the new owner — otherwise attendees see the meeting twice.
  let currentPush = pushState;
  if (pushState && pushState.organizerUserId !== call.createdByUserId) {
    const withdrawn = await removePushedEvent(call.id, call.externalId, pushState);
    if (!withdrawn) {
      logger.warn(`${TAG} Previous organizer's event left in place; pushing under the new organizer`, {
        callId: call.externalId,
        orphanedEventId: pushState.eventId,
        previousOrganizerUserId: pushState.organizerUserId,
        organizerUserId: call.createdByUserId,
      });
    }
    currentPush = null;
  }

  const attendeeEmails = await resolveAttendeeEmails(call.id, organizer.email);
  // Every scheduled call is created with a roomLink; derive it from the
  // public id rather than emit a dead "Join" link if one is ever missing.
  const roomLink = call.roomLink ?? buildCallInviteUrl(call.externalId);
  // Title and description are sealed: the hash takes their digests in their place, and the
  // event description (agenda above the join block) is built by compose.
  const sealed = await readRowFacts(
    'Call',
    call,
    { title: { textDigest: derive.textDigest }, description: { textIsEmpty: derive.textIsEmpty, textDigest: derive.textDigest } },
    call.workspaceId,
  );
  const hasAgenda = !!call.description && sealed.description?.textIsEmpty === false;
  const description = hasAgenda
    ? await composeSafe(
        { template: joinTextTemplate, inputs: { parts: [{ sealed: call.description, steps: ['trim'] }, `\n\n${joinBlock(roomLink)}`] } },
        { workspaceId: call.workspaceId },
      )
    : undefined;
  if (description?.unchanged) throw new Error('joinText: compose returned unchanged without a current value');
  const body = buildGoogleEventBody({
    title: call.title ?? 'Xyne Call',
    description: description?.value,
    roomLink,
    startsAt: call.startsAt,
    endsAt: call.endsAt,
    timezone: call.timezone,
    attendeeEmails,
    callId: call.id,
    callExternalId: call.externalId,
  });

  const contentHash = hashEventBody(
    body,
    call.title ? sealed.title?.textDigest : undefined,
    hasAgenda ? sealed.description?.textDigest : undefined,
  );

  // Nothing about the event changed since the last push. Reconciles run for
  // reasons that have nothing to do with the calendar (a series cascade, a
  // buffer replenishment, a retry), so skipping a no-op write also avoids
  // needless churn on every attendee's calendar entry.
  if (currentPush?.eventId && currentPush.contentHash === contentHash) {
    logger.info(`${TAG} Event already matches call; skipping update`, {
      callId: call.externalId,
      eventId: currentPush.eventId,
    });
    return;
  }

  // sendUpdates:'none' on every write. The event (and the Xyne join link)
  // still lands on each invitee's calendar; Google just does not send the
  // invitation/update emails — Xyne owns participant notification.
  const write = (eventId?: string) =>
    runWithScopeParent({ kind: 'source', id: resolved.credentials.sourceId }, () =>
      writeGoogleEventSealed({
        accessToken: resolved.credentials.accessToken,
        body,
        sendUpdates: 'none',
        workspaceId: call.workspaceId,
        ...(eventId && { eventId }),
      }),
    );
  let event;
  if (currentPush?.eventId) {
    try {
      event = await write(currentPush.eventId);
    } catch (err) {
      if (!(err instanceof GoogleCalendarEventGoneError)) throw err;
      // Someone deleted the event straight from Google. Re-create it rather
      // than leaving the call permanently invisible on their calendar.
      logger.warn(`${TAG} Pushed event vanished; re-creating`, {
        callId: call.externalId,
        eventId: currentPush.eventId,
      });
      event = await write();
    }
  } else {
    event = await write();
  }

  if (!event.id) {
    throw new Error(`Google returned an event without an id for call ${call.externalId}`);
  }

  await repositories.calls.setGoogleCalendarPushState(call.id, {
    eventId: event.id,
    sourceId: resolved.sourceId,
    organizerUserId: call.createdByUserId,
    contentHash,
    ...(event.htmlLink ? { htmlLink: event.htmlLink } : {}),
    syncedAt: new Date().toISOString(),
  });

  logger.info(`${TAG} Pushed call to organizer's calendar`, {
    callId: call.externalId,
    eventId: event.id,
    attendees: attendeeEmails.length,
    created: !currentPush?.eventId,
  });
}

/**
 * Make the organizer's Google Calendar match this call's current state.
 * Safe to call repeatedly; safe to call for calls that will never push.
 *
 * Returns the `updatedAt` of the row it reconciled against, so a caller can
 * tell whether the call was edited again while this ran, or null when there
 * was no such row.
 */
export async function syncCallToGoogleCalendar(
  callId: string,
  callExternalId: string,
  asCreator: <R>(fn: () => Promise<R>) => Promise<R>,
): Promise<Date | null> {
  // Read as the call's creator (the job carries their workspace and id), under the Call ACL.
  const call = await asCreator(() => repositories.calls.findForCalendarPush(callId));

  if (!call) {
    logger.warn(`${TAG} Call not found; nothing to sync`, { callId: callExternalId });
    return null;
  }

  if (!PUSHABLE_ORIGINS.has(call.callOrigin)) return call.updatedAt;

  await syncCallToGoogleCalendarAsCreator(call);

  return call.updatedAt;
}
