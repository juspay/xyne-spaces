/**
 * Google Calendar API Client
 *
 * Low-level primitives for the Google Calendar API, every call through sendExternal (the egress
 * gateway when it is on, direct otherwise). No sync orchestration — only API calls and reading
 * their answers.
 *
 * An event comes back as facts (ids, dates, links, emails, the Xyne extended properties) and its
 * title and description as sealed values (stored as Call.title / Call.description as they are):
 * the backend never reads an event's free text. Token refresh stays direct (calendarTokenRefresh).
 */

import { type GCalEvent } from '@/services/googleCalendarCallStore';
import { logger } from '@/utils/logger';
import { sendExternal, unreadableText } from '@/services/encryption/egress';
import { gatewayAnswerFacts, gatewayAnswerUnreadable } from '@/services/callAi/gatewayLlm';
import type { FieldFacts, UnreadableString } from '@xyne/spec';

/** A Google access token: sealed (ExternalSource.accessToken, through the gateway) or a legacy one still in `credentials`. */
export type GoogleAccessToken = string | UnreadableString;

const TAG = '[CALENDAR_SYNC][GOOGLE][API]';
const API = 'https://www.googleapis.com/calendar/v3/calendars/primary';

/** Thrown when a PATCH is rejected due to a stale etag (If-Match precondition failed). */
export class GoogleCalendarPatchConflictError extends Error {
  constructor(eventId: string) {
    super(`Google Calendar PATCH conflict (412) for event ${eventId}`);
    this.name = 'GoogleCalendarPatchConflictError';
  }
}

/**
 * Thrown when the event no longer exists on Google (404) or was already
 * deleted (410). Callers that mirror a Xyne row onto Calendar treat this as
 * "the remote copy is gone" and either re-create it or drop their stored
 * event id, rather than failing the job forever.
 */
export class GoogleCalendarEventGoneError extends Error {
  constructor(eventId: string) {
    super(`Google Calendar event ${eventId} no longer exists`);
    this.name = 'GoogleCalendarEventGoneError';
  }
}

/** Who Google emails when a write changes an event. */
export type GoogleSendUpdates = 'all' | 'externalOnly' | 'none';

type Facts = Record<string, FieldFacts>;
type Sealed = Record<string, UnreadableString>;

/** One fact of an answer, by its indexed field path. */
function fact<T = string>(facts: Facts, path: string, name: string): T | undefined {
  const value = (facts[path] as Record<string, unknown> | undefined)?.[name];
  return value === null ? undefined : (value as T | undefined);
}

function objectAt(value: unknown, key: string): Record<string, unknown> | undefined {
  const inner = value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
  return inner && typeof inner === 'object' && !Array.isArray(inner) ? (inner as Record<string, unknown>) : undefined;
}

function countAt(value: unknown, key: string): number {
  const inner = value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
  return Array.isArray(inner) ? inner.length : 0;
}

const XYNE_PROPERTIES: Array<[string, string]> = [
  ['xyneManaged', 'externalId'],
  ['xyneCallId', 'externalId'],
  ['xyneRoomLink', 'httpsUrl'],
  ['xyneChannelId', 'externalId'],
  ['xyneOrigin', 'externalId'],
];

/**
 * One event of an answer (googleCalendarEvents / googleCalendarEventFull) at `prefix` (`items[3].`
 * or ''): `raw` is that event as the answer holds it, for its booleans and list lengths.
 */
function eventFromAnswer(facts: Facts, sealed: Sealed, raw: unknown, prefix: string): GCalEvent {
  const at = (path: string, name: string) => fact(facts, `${prefix}${path}`, name);
  const dateTime = (side: 'start' | 'end') =>
    objectAt(raw, side)
      ? {
          dateTime: at(`${side}.dateTime`, 'isoDateTime'),
          date: at(`${side}.date`, 'isoDateTime'),
          timeZone: at(`${side}.timeZone`, 'resourceName'),
        }
      : undefined;
  const properties = (scope: 'private' | 'shared') => {
    const values = Object.fromEntries(
      XYNE_PROPERTIES.flatMap(([key, name]) => {
        const value = at(`extendedProperties.${scope}.${key}`, name);
        return value ? [[key, value]] : [];
      }),
    );
    return Object.keys(values).length > 0 ? values : undefined;
  };
  const organizer = objectAt(raw, 'organizer');
  const conference = objectAt(raw, 'conferenceData');
  const entryPoints = conference ? countAt(conference, 'entryPoints') : 0;
  const attendees = countAt(raw, 'attendees');
  const attendeeList = (raw as { attendees?: Array<{ self?: unknown }> }).attendees ?? [];
  const descriptionSealed = sealed[`${prefix}description`];
  const privateProperties = properties('private');
  const sharedProperties = properties('shared');

  return {
    id: at('id', 'externalId'),
    etag: at('etag', 'httpEtag'),
    summary: sealed[`${prefix}summary`],
    description: descriptionSealed,
    descriptionIsEmpty: !descriptionSealed || fact<boolean>(facts, `${prefix}description`, 'textIsEmpty') !== false,
    descriptionUrls: [
      ...((at('description', 'allUrls') as unknown as string[] | undefined) ?? []),
      ...((at('description', 'hrefUrls') as unknown as string[] | undefined) ?? []),
    ],
    status: at('status', 'externalId'),
    eventType: at('eventType', 'externalId'),
    recurringEventId: at('recurringEventId', 'externalId'),
    htmlLink: at('htmlLink', 'httpsUrl'),
    hangoutLink: at('hangoutLink', 'httpsUrl'),
    start: dateTime('start'),
    end: dateTime('end'),
    organizer: organizer
      ? { email: at('organizer.email', 'emailAddress'), ...(typeof organizer.self === 'boolean' && { self: organizer.self }) }
      : undefined,
    attendees: attendees
      ? Array.from({ length: attendees }, (_, index) => {
          const self = attendeeList[index]?.self;
          return {
            email: at(`attendees[${index}].email`, 'emailAddress'),
            responseStatus: at(`attendees[${index}].responseStatus`, 'externalId'),
            ...(typeof self === 'boolean' && { self }),
          };
        })
      : undefined,
    conferenceData: conference
      ? {
          entryPoints: entryPoints
            ? Array.from({ length: entryPoints }, (_, index) => ({
                uri: at(`conferenceData.entryPoints[${index}].uri`, 'httpsUrl'),
                entryPointType: at(`conferenceData.entryPoints[${index}].entryPointType`, 'externalId'),
              }))
            : undefined,
        }
      : undefined,
    extendedProperties:
      privateProperties || sharedProperties
        ? { ...(privateProperties && { private: privateProperties }), ...(sharedProperties && { shared: sharedProperties }) }
        : undefined,
  };
}

/** One Calendar API call through sendExternal; a non-2xx answer is the status only (its body may echo the event). */
async function calendarCall(params: {
  url: string;
  accessToken: GoogleAccessToken;
  workspaceId: string;
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: Record<string, unknown>;
  headers?: Record<string, string>;
  operation: string;
}) {
  return sendExternal({
    direct: {
      url: params.url,
      method: params.method ?? 'GET',
      headers: { Authorization: unreadableText`Bearer ${params.accessToken}`, ...params.headers },
    },
    // A GET sends none; the seal takes JSON.
    body: params.body ?? {},
    workspaceId: params.workspaceId,
    timeoutMs: 30_000,
    operation: params.operation,
  });
}

/** A list answer's events and its next page / sync tokens. */
async function readEventPage(response: Awaited<ReturnType<typeof sendExternal>>, workspaceId: string) {
  const { facts, sealed } = await gatewayAnswerUnreadable('googleCalendarEvents', response, workspaceId);
  const items = (response.body as { items?: unknown[] } | null)?.items;
  const list = Array.isArray(items) ? items : [];
  return {
    items: list.map((raw, index) => eventFromAnswer(facts, sealed, raw, `items[${index}].`)),
    nextPageToken: fact(facts, 'nextPageToken', 'pageToken'),
    nextSyncToken: fact(facts, 'nextSyncToken', 'pageToken'),
  };
}

/** One whole event answer (googleCalendarEventFull). */
async function readEvent(response: Awaited<ReturnType<typeof sendExternal>>, workspaceId: string): Promise<GCalEvent> {
  const { facts, sealed } = await gatewayAnswerUnreadable('googleCalendarEventFull', response, workspaceId);
  return eventFromAnswer(facts, sealed, response.body ?? {}, '');
}

export async function getGoogleEventById(accessToken: GoogleAccessToken, eventId: string, workspaceId: string): Promise<GCalEvent> {
  const res = await calendarCall({
    url: `${API}/events/${encodeURIComponent(eventId)}`,
    accessToken,
    workspaceId,
    operation: 'google-calendar.events.get',
  });
  if (res.status < 200 || res.status >= 300) throw new Error(`Google Calendar API ${res.status}`);
  return readEvent(res, workspaceId);
}

/**
 * PATCH a single Google Calendar event owned by the connected (organizer)
 * user. Used by the Xyne Call Link Auto-Injection reconciler to replace/inject
 * the conference entry and description block. `body` may hold sealed values
 * (the description, built by compose). Callers own retry-on-conflict
 * decisions; this function only performs the network call and surfaces a
 * typed error for 412 so callers can distinguish "stale etag, re-evaluate
 * once" from other failures.
 *
 * `sendUpdates` defaults to 'none': the reconciler should not make Google email
 * attendees — Xyne owns participant notification. Callers may still opt in explicitly.
 */
export async function patchGoogleEvent(
  accessToken: GoogleAccessToken,
  eventId: string,
  body: Record<string, unknown>,
  options: { workspaceId: string; conferenceDataVersion?: boolean; etag?: string; sendUpdates?: GoogleSendUpdates }
): Promise<GCalEvent> {
  // Webhook delivery is unaffected by sendUpdates.
  const params = new URLSearchParams({ sendUpdates: options.sendUpdates ?? 'none' });
  if (options.conferenceDataVersion) {
    params.set('conferenceDataVersion', '1');
  }

  const res = await calendarCall({
    url: `${API}/events/${encodeURIComponent(eventId)}?${params.toString()}`,
    accessToken,
    workspaceId: options.workspaceId,
    method: 'PATCH',
    body,
    headers: options.etag ? { 'If-Match': options.etag } : undefined,
    operation: 'google-calendar.events.patch',
  });

  if (res.status === 412) {
    throw new GoogleCalendarPatchConflictError(eventId);
  }

  if (res.status === 404 || res.status === 410) {
    throw new GoogleCalendarEventGoneError(eventId);
  }

  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Google Calendar API ${res.status}`);
  }

  return readEvent(res, options.workspaceId);
}

/**
 * Insert (no `eventId`) or patch an event whose body may hold sealed values (a call's title as
 * `summary`, a whole JSON value): it leaves through the egress gateway (`google-calendar`) when
 * that is on, direct otherwise. The answer comes back unencrypted, so only `id` and `htmlLink`
 * are asked for.
 */
export async function writeGoogleEventSealed(params: {
  accessToken: GoogleAccessToken;
  body: Record<string, unknown>;
  eventId?: string;
  sendUpdates?: GoogleSendUpdates;
  workspaceId: string;
}): Promise<Pick<GCalEvent, 'id' | 'htmlLink'>> {
  const query = new URLSearchParams({ sendUpdates: params.sendUpdates ?? 'none', fields: 'id,htmlLink' });
  const path = `/calendar/v3/calendars/primary/events${params.eventId ? `/${encodeURIComponent(params.eventId)}` : ''}?${query.toString()}`;
  const method = params.eventId ? 'PATCH' : 'POST';
  const authorization = unreadableText`Bearer ${params.accessToken}`;
  const res = await sendExternal({
    direct: { url: `https://www.googleapis.com${path}`, method, headers: { Authorization: authorization } },
    body: params.body,
    workspaceId: params.workspaceId,
    timeoutMs: 30_000,
    // The answer comes back encrypted for this lane: only its id and link are read, as facts.
    operation: params.eventId ? 'google-calendar.events.patch' : 'google-calendar.events.insert',
  });
  if (params.eventId && (res.status === 404 || res.status === 410)) {
    throw new GoogleCalendarEventGoneError(params.eventId);
  }
  if (res.status < 200 || res.status >= 300) {
    // The status only: the answer can echo the sealed event.
    throw new Error(`Google Calendar API ${res.status}`);
  }
  const facts = await gatewayAnswerFacts('googleCalendarEvent', res, params.workspaceId);
  const event: Pick<GCalEvent, 'id' | 'htmlLink'> = {
    id: facts.id?.externalId ?? undefined,
    htmlLink: facts.htmlLink?.httpsUrl ?? undefined,
  };
  return event;
}

/**
 * Delete an event from the connected user's primary calendar. A 404/410 means
 * someone already removed it, which is the state the caller wanted, so it
 * resolves instead of throwing. Only the status is read.
 */
export async function deleteGoogleEvent(
  accessToken: GoogleAccessToken,
  eventId: string,
  options: { sendUpdates?: GoogleSendUpdates; workspaceId: string }
): Promise<void> {
  const params = new URLSearchParams({ sendUpdates: options.sendUpdates ?? 'none' });

  const res = await sendExternal({
    direct: {
      url: `${API}/events/${encodeURIComponent(eventId)}?${params.toString()}`,
      method: 'DELETE',
      headers: { Authorization: unreadableText`Bearer ${accessToken}` },
    },
    body: {},
    workspaceId: options.workspaceId,
    timeoutMs: 30_000,
    operation: 'google-calendar.events.delete',
  });

  if ((res.status >= 200 && res.status < 300) || res.status === 404 || res.status === 410) return;
  throw new Error(`Google Calendar API ${res.status}`);
}

interface CalendarFetchResult<TEvent> {
  events: TEvent[];
  truncated: boolean;
}

interface GoogleIncrementalChangesResult {
  events: GCalEvent[];
  nextSyncToken: string | null;
  nextPageToken: string | null;
  needsFullSync: boolean;
}

function googlePageSize(maxEvents?: number): string {
  return String(Math.max(1, Math.min(maxEvents ?? 2500, 2500)));
}

function appendWithLimit<T>(target: T[], items: T[], maxEvents?: number): boolean {
  if (maxEvents === undefined) {
    target.push(...items);
    return false;
  }

  const remaining = maxEvents - target.length;
  if (remaining <= 0) return items.length > 0;

  target.push(...items.slice(0, remaining));
  return items.length > remaining;
}

/** One page of the primary calendar's events. */
async function fetchEventPage(accessToken: GoogleAccessToken, workspaceId: string, params: URLSearchParams) {
  const res = await calendarCall({
    url: `${API}/events?${params.toString()}`,
    accessToken,
    workspaceId,
    operation: 'google-calendar.events.list',
  });
  return { status: res.status, page: res.status >= 200 && res.status < 300 ? await readEventPage(res, workspaceId) : null };
}

export async function fetchGoogleEventsInRange(
  accessToken: GoogleAccessToken,
  workspaceId: string,
  timeMin: Date,
  timeMax: Date,
  maxEvents?: number
): Promise<CalendarFetchResult<GCalEvent>> {
  const events: GCalEvent[] = [];
  let pageToken: string | undefined;
  let truncated = false;

  do {
    const params = new URLSearchParams({
      timeMin: timeMin.toISOString(),
      timeMax: timeMax.toISOString(),
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: googlePageSize(maxEvents),
      ...(pageToken ? { pageToken } : {}),
    });

    const { status, page } = await fetchEventPage(accessToken, workspaceId, params);
    if (!page) throw new Error(`Google Calendar API ${status}`);

    truncated = appendWithLimit(events, page.items, maxEvents) || truncated;
    pageToken = page.nextPageToken;
    if (maxEvents !== undefined && events.length >= maxEvents && pageToken) {
      truncated = true;
      pageToken = undefined;
    }
  } while (pageToken && !truncated);

  return { events, truncated: truncated || Boolean(pageToken) };
}

export async function fetchGoogleIncrementalChanges(
  accessToken: GoogleAccessToken,
  workspaceId: string,
  syncToken: string,
  options?: { maxEvents?: number; pageToken?: string }
): Promise<GoogleIncrementalChangesResult> {
  const params = new URLSearchParams({
    syncToken,
    singleEvents: 'true',
    maxResults: googlePageSize(options?.maxEvents),
    ...(options?.pageToken ? { pageToken: options.pageToken } : {}),
  });

  const { status, page } = await fetchEventPage(accessToken, workspaceId, params);

  if (status === 410) {
    return { events: [], nextSyncToken: null, nextPageToken: null, needsFullSync: true };
  }

  if (!page) throw new Error(`Google Calendar API ${status}`);

  return {
    events: page.items.slice(0, options?.maxEvents),
    nextSyncToken: page.nextSyncToken ?? null,
    nextPageToken: page.nextPageToken ?? null,
    needsFullSync: false,
  };
}

export async function fetchAllGoogleEventsForBaseline(
  accessToken: GoogleAccessToken,
  workspaceId: string,
  maxEvents?: number
): Promise<{ events: GCalEvent[]; nextSyncToken: string; truncated: boolean }> {
  const events: GCalEvent[] = [];
  let pageToken: string | undefined;
  let nextSyncToken: string | undefined;
  let totalEvents = 0;
  let eligibleEvents = 0;
  let truncated = false;
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 1);

  do {
    const params = new URLSearchParams({
      singleEvents: 'true',
      maxResults: '2500',
      ...(pageToken ? { pageToken } : {}),
    });

    const { status, page } = await fetchEventPage(accessToken, workspaceId, params);
    if (!page) throw new Error(`Google Calendar API ${status}`);

    totalEvents += page.items.length;

    const filtered = page.items.filter((e) => {
      const start = e.start?.dateTime ?? e.start?.date;
      if (!start) return true;
      return new Date(start) >= cutoff;
    });

    eligibleEvents += filtered.length;
    truncated = appendWithLimit(events, filtered, maxEvents) || truncated;

    if (page.nextSyncToken) {
      nextSyncToken = page.nextSyncToken;
    }
    pageToken = page.nextPageToken;
  } while (pageToken);

  if (!nextSyncToken) {
    throw new Error('No nextSyncToken in full sync response');
  }

  logger.info(
    `${TAG} Baseline fetch: ${totalEvents} total, ${eligibleEvents} after time filter, ${events.length} selected`
  );

  return { events, nextSyncToken, truncated };
}

/** A watch channel on the primary calendar's events (`events.watch`): its id, resource id and expiry. */
export async function watchGoogleCalendarEvents(params: {
  accessToken: GoogleAccessToken;
  workspaceId: string;
  channelId: string;
  address: string;
  token: string;
  ttlSeconds: string;
}): Promise<{ id?: string; resourceId?: string; expiration?: string }> {
  const res = await calendarCall({
    url: `${API}/events/watch`,
    accessToken: params.accessToken,
    workspaceId: params.workspaceId,
    method: 'POST',
    body: { id: params.channelId, type: 'web_hook', address: params.address, token: params.token, params: { ttl: params.ttlSeconds } },
    operation: 'google-calendar.events.watch',
  });
  if (res.status < 200 || res.status >= 300) throw new Error(`Google Calendar watch ${res.status}`);
  const facts = await gatewayAnswerFacts('googleCalendarChannel', res, params.workspaceId);
  return {
    id: fact(facts, 'id', 'externalId'),
    resourceId: fact(facts, 'resourceId', 'externalId'),
    expiration: fact(facts, 'expiration', 'externalId'),
  };
}

/** Stops a watch channel (`channels.stop`); only the status is read. */
export async function stopGoogleCalendarChannel(accessToken: GoogleAccessToken, channelId: string, resourceId: string, workspaceId: string): Promise<void> {
  const res = await sendExternal({
    direct: {
      url: 'https://www.googleapis.com/calendar/v3/channels/stop',
      method: 'POST',
      headers: { Authorization: unreadableText`Bearer ${accessToken}` },
    },
    body: { id: channelId, resourceId },
    workspaceId,
    timeoutMs: 30_000,
    operation: 'google-calendar.channels.stop',
  });
  if (res.status < 200 || res.status >= 300) throw new Error(`Google Calendar channels.stop ${res.status}`);
}
