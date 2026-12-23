/**
 * Calendar Conference Patcher (Xyne Call Link Auto-Injection)
 *
 * Builds the managed description block for a Google Calendar event and
 * PATCHes it via the organizer's delegated OAuth token.
 * - Internal-only events: clears the existing (non-Xyne) conference entry
 *   AND upserts the description link. Google Calendar's API only accepts a
 *   custom (addOn-type) conference entry from applications registered as an
 *   actual Google Workspace Marketplace conferencing partner — confirmed via
 *   a live 400 "Invalid conference data" response, so we cannot render
 *   "Join Xyne Call" in the native join UI without that registration. Instead
 *   we remove the stale/incorrect conference so it doesn't linger, and rely
 *   on the description link as the join path (FR-9, reduced scope).
 * - External-participant events: description link only, conference entry
 *   left untouched (FR-4/FR-9).
 * On a 412 (stale etag) the caller gets one fresh re-fetch + retry; beyond
 * that it surfaces the error so the reconciler leaves the event untouched.
 */

import type { GoogleAccessToken } from '@/services/googleCalendarApi';
import { type GCalEvent } from '@/services/googleCalendarCallStore';
import {
  getGoogleEventById,
  patchGoogleEvent,
  GoogleCalendarPatchConflictError,
} from '@/services/googleCalendarApi';
import { escapeHtmlAttribute } from '@/services/calendarEventPayload';
import { calendarManagedDescriptionTemplate } from '@xyne/spec';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import { logger } from '@/utils/logger';

const TAG = '[CALENDAR_SYNC][GOOGLE][CONFERENCE_PATCHER]';

// The managed block is built by compose (calendarManagedDescription): the description is sealed.
export { upsertManagedDescription } from '@xyne/transform';

/**
 * Google Calendar conferenceData payload used to clear an existing (non-Xyne)
 * conference entry. Google rejects custom addOn-type conference entries from
 * apps that aren't a registered conferencing partner, so the best we can do
 * without that registration is remove the stale entry rather than replace it.
 */
export const CLEARED_CONFERENCE_DATA = null;

export interface ReconcileConferenceOptions {
  roomLink: string;
  xyneCallId: string;
  /** Organizer's self-DM channel backing the Call row, so joinCall can resolve a real Channel. */
  channelId: string;
  /** True for internal-only events — also clears the existing conference entry. */
  replaceConference: boolean;
}

/**
 * The PATCH body. The description (sealed) with the managed block upserted is built by compose;
 * only the Xyne private properties are sent: a PATCH merges `extendedProperties.private`, so the
 * event's other private properties stay as they are.
 */
async function buildPatchBody(event: GCalEvent, workspaceId: string, options: ReconcileConferenceOptions) {
  const composed = await composeSafe(
    {
      template: calendarManagedDescriptionTemplate,
      inputs: { description: event.descriptionIsEmpty ? null : (event.description ?? null), roomLink: options.roomLink },
    },
    { workspaceId },
  );
  if (composed.unchanged) throw new Error('calendarManagedDescription: compose returned no value');

  const body: Record<string, unknown> = {
    description: composed.value,
    extendedProperties: {
      private: {
        xyneManaged: 'true',
        xyneCallId: options.xyneCallId,
        xyneRoomLink: options.roomLink,
        xyneChannelId: options.channelId,
      },
    },
  };

  if (options.replaceConference) {
    body.conferenceData = CLEARED_CONFERENCE_DATA;
  }

  return body;
}

/** Whether Google already contains the exact managed state this PATCH would establish. */
export function isEventReconciledWithOptions(
  event: GCalEvent,
  options: ReconcileConferenceOptions
): boolean {
  const privateProperties = event.extendedProperties?.private;
  if (
    privateProperties?.xyneManaged !== 'true' ||
    privateProperties.xyneCallId !== options.xyneCallId ||
    privateProperties.xyneRoomLink !== options.roomLink ||
    privateProperties.xyneChannelId !== options.channelId
  ) {
    return false;
  }

  const urls = event.descriptionUrls ?? [];
  const hasRoomLink = urls.includes(options.roomLink) || urls.includes(escapeHtmlAttribute(options.roomLink));
  if (!hasRoomLink) return false;

  if (!options.replaceConference) return true;
  return (event.conferenceData?.entryPoints ?? []).length === 0;
}

/**
 * PATCH the organizer's Calendar event with the managed description (and,
 * for internal-only events, the replaced conference entry). Retries exactly
 * once on a 412 conflict by re-fetching the event and rebuilding the patch
 * against its fresh etag; any further failure is thrown for the caller to
 * log and skip (event is left untouched until the next sync).
 */
export async function reconcileEventConference(
  accessToken: GoogleAccessToken,
  event: GCalEvent,
  workspaceId: string,
  options: ReconcileConferenceOptions
): Promise<GCalEvent> {
  if (!event.id) {
    throw new Error('Cannot patch a Google Calendar event without an id');
  }

  const attemptPatch = async (target: GCalEvent): Promise<GCalEvent> => {
    const body = await buildPatchBody(target, workspaceId, options);
    return patchGoogleEvent(accessToken, target.id!, body, {
      workspaceId,
      conferenceDataVersion: options.replaceConference,
      etag: target.etag,
    });
  };

  try {
    return await attemptPatch(event);
  } catch (err) {
    if (!(err instanceof GoogleCalendarPatchConflictError)) throw err;

    logger.warn(`${TAG} Patch conflict, re-evaluating once`, { eventId: event.id });
    const fresh = await getGoogleEventById(accessToken, event.id, workspaceId);
    if (isEventReconciledWithOptions(fresh, options)) {
      logger.info(`${TAG} Fresh event already reconciled after conflict`, { eventId: event.id });
      return fresh;
    }
    return attemptPatch(fresh);
  }
}
