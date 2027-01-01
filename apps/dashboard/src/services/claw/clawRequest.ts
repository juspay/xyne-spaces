// Shared fetch helper for the claw-auth backend. Mirrors the reference
// frontend's `request()` (xyne-claw-auth/frontend/src/lib/api.ts): same
// base-URL resolution, cookie auth, JSON default headers, and a typed error.
//
// The existing read-only services (clawAuthAgentsService, clawMcpService,
// clawSkillsService) inline their own fetch calls; anything with request
// bodies / error surfaces (the create wizard) routes through this instead.

import {
  openRows,
  openTextMarkers,
  TransitReader,
  type RunTextRow,
} from '../../../../../packages/xyne-claw-shared/browser/transit';
import {
  ADMIN_ACTION_FAILURES,
  type AdminRequest,
  sendApproved,
} from '../../../../../packages/xyne-claw-shared/browser/admin-approval';

// Same base as the other claw services: same-origin `/claw` by default (the
// dashboard host routes `/claw/*` to claw-auth; local dev uses the Vite proxy
// for `/claw/api/v1`).
export const CLAW_API_BASE = import.meta.env.VITE_CLAW_API_BASE_URL || '/claw';

/** Typed error carrying the HTTP status so callers can branch on it. */
export class ClawApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ClawApiError';
    this.status = status;
  }
}

/** Whether the user closed the passkey prompt that an admin's change asked for. */
export const isPasskeyCancelled = (error: unknown): boolean =>
  error instanceof ClawApiError && error.message === 'passkey-cancelled';

/** Converts a claw request failure to safe, consistent user-facing copy. */
export const clawErrorText = (error: unknown, fallback: string): string => {
  if (error instanceof ClawApiError && error.status === 403) {
    return ADMIN_ACTION_FAILURES[error.message] ?? 'You don’t have permission to do that';
  }
  // claw-auth answers a refusal on an id as 404, the same as an id that doesn't exist.
  if (error instanceof ClawApiError && error.status === 404) {
    return 'Not found, or you don’t have permission to do that';
  }
  return error instanceof Error ? error.message : fallback;
};

export interface ClawRequestInit extends Omit<RequestInit, 'body'> {
  /** A function is called for each send: a device signature in the body is short-lived. */
  body?: BodyInit | null | (() => Promise<BodyInit | null>);
  /** The row the page shows, for a change an admin's passkey may have to approve (AdminRequest). */
  shown?: object;
  /** What the button may ask the admin's passkey for; without it, no prompt opens. */
  approves?: AdminRequest['approves'];
  /** false: keep `⟦text⟧` markers (a caller that needs the ids, e.g. to diff two versions). */
  openTexts?: boolean;
}

export interface ClawApiRequestInit extends Omit<ClawRequestInit, 'headers'> {
  userId?: string;
  headers?: Record<string, string>;
}

/**
 * `value` with its stored agent texts (`⟦text⟧` markers: prompts, skills, files, instructions)
 * opened for this browser; plain text passes through and a marker it can't open stays.
 */
export function openClawTexts<T>(value: T): Promise<T> {
  // A marker this browser can't open (not approved yet, a refused id) stays, as the screen shows.
  return openTextMarkers(`${CLAW_API_BASE}/api/v1`, {}, value).catch(() => value);
}

/**
 * Fetch `path` (relative to `CLAW_API_BASE`) with cookie auth and JSON headers.
 * Throws `ClawApiError` on non-2xx, reading `{ error }` from the body when
 * present. Returns the parsed JSON body as `T`.
 */
/** Listed runs or chats with their run text (`⟦ref⟧`: task, answer, title, cards) opened for this browser. */
export const openClawRuns = <R extends RunTextRow>(rows: R[]): Promise<R[]> =>
  openRows(`${CLAW_API_BASE}/api/v1`, rows);

/** `value`'s run text opened in conversation `conv` of agent `slug`; as it came without one. */
export function openClawRunText<T>(
  slug: string,
  conv: string | null | undefined,
  value: T,
): Promise<T> {
  if (!conv) return Promise.resolve(value);
  return new TransitReader(
    `${CLAW_API_BASE}/api/v1/agent-chat/${encodeURIComponent(slug)}/chat`,
    {},
  )
    .openMarkers(conv, value)
    .catch(() => value);
}

export async function clawRequest<T>(path: string, init: ClawRequestInit = {}): Promise<T> {
  const { shown, approves, body: sent, openTexts, ...rest } = init;
  const url = `${CLAW_API_BASE}${path}`;
  const res = await sendApproved(
    { method: init.method ?? 'GET', url, body: sent, shown, approves },
    (body, approval) =>
      // Central claw transport predates the dashboard's axios-only service rule.
      // eslint-disable-next-line local-rules/no-fetch-use-axios
      fetch(url, {
        credentials: 'include',
        ...rest,
        ...(body === undefined ? {} : { body }),
        headers: {
          'Content-Type': 'application/json',
          ...init.headers,
          ...approval,
        },
      }),
    // Loaded when needed: clawDevice imports this file.
    async (answer, request) => (await import('./clawDevice')).approveClawChange(answer, request),
  );

  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ClawApiError(res.status, body.error ?? `Request failed: ${res.status}`);
  }

  const body = (await res.json()) as T;
  return openTexts === false ? body : openClawTexts(body);
}

/** Calls a standard `/api/v1` endpoint and unwraps its `{ success, data }` envelope. */
export async function clawApiRequest<T>(path: string, init: ClawApiRequestInit = {}): Promise<T> {
  const { userId, headers, ...rest } = init;
  const body = await clawRequest<{ success: boolean; data: T }>(`/api/v1${path}`, {
    ...rest,
    headers: {
      ...(userId ? { 'x-user-id': userId } : {}),
      ...headers,
    },
  });
  return body.data;
}
