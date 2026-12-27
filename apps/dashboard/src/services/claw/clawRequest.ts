// Shared fetch helper for the claw-auth backend. Mirrors the reference
// frontend's `request()` (xyne-claw-auth/frontend/src/lib/api.ts): same
// base-URL resolution, cookie auth, JSON default headers, and a typed error.
//
// The existing read-only services (clawAuthAgentsService, clawMcpService,
// clawSkillsService) inline their own fetch calls; anything with request
// bodies / error surfaces (the create wizard) routes through this instead.

import { rememberConfigs } from '../../../../../packages/xyne-claw-shared/browser/agent-config';
import type { StoredTexts } from '../../../../../packages/xyne-claw-shared/src/stored-texts';
import {
  openRows,
  openTextMarkers,
  openTexts,
  openTwinTexts,
  TransitReader,
  type RunTextRow,
} from '../../../../../packages/xyne-claw-shared/browser/transit';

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

/** Converts a claw request failure to safe, consistent user-facing copy. */
export const clawErrorText = (error: unknown, fallback: string): string => {
  if (error instanceof ClawApiError && error.status === 403) {
    return 'You don’t have permission to do that';
  }
  // claw-auth answers a refusal on an id as 404, the same as an id that doesn't exist.
  if (error instanceof ClawApiError && error.status === 404) {
    return 'Not found, or you don’t have permission to do that';
  }
  return error instanceof Error ? error.message : fallback;
};

export interface ClawApiRequestInit extends Omit<RequestInit, 'headers'> {
  userId?: string;
  headers?: Record<string, string>;
  /** What the reply holds, for its stored texts to be opened; without it their markers stay. */
  texts?: StoredTexts;
}

/**
 * `value`, a reply holding `kind`, with its stored texts opened for this browser in the fields that
 * hold them (packages/xyne-claw-shared/src/stored-texts.ts); plain text passes through.
 */
export function openClawTexts<T>(value: T, kind: StoredTexts): Promise<T> {
  rememberConfigs(value);
  // A marker this browser can't open (not approved yet, a refused id) stays, as the screen shows.
  return openTextMarkers(`${CLAW_API_BASE}/api/v1`, {}, value, kind).catch(() => value);
}

/** Stored texts by id, as openTexts gives them; none when this browser can't open them. */
export const openClawTextIds = (ids: string[]): Promise<Map<string, string>> =>
  openTexts(`${CLAW_API_BASE}/api/v1`, {}, ids).catch(() => new Map<string, string>());

/**
 * Fetch `path` (relative to `CLAW_API_BASE`) with cookie auth and JSON headers.
 * Throws `ClawApiError` on non-2xx, reading `{ error }` from the body when
 * present. Returns the parsed JSON body as `T`.
 */
/** Listed runs or chats with their run text (`⟦ref⟧`: task, answer, title, cards) opened for this browser. */
export const openClawRuns = <R extends RunTextRow>(rows: R[]): Promise<R[]> =>
  openRows(`${CLAW_API_BASE}/api/v1`, rows);

/** The signed-in person's proposed memories opened for this browser; as they came when it can't. */
export const openClawTwinTexts = <T>(value: T): Promise<T> =>
  openTwinTexts(`${CLAW_API_BASE}/api/v1`, value);

/** `value`'s run text opened in conversation `conv` of agent `slug`; as it came without one. `card`: an approval card's. */
export function openClawRunText<T>(
  slug: string,
  conv: string | null | undefined,
  value: T,
  card = false,
): Promise<T> {
  if (!conv) return Promise.resolve(value);
  return new TransitReader(
    `${CLAW_API_BASE}/api/v1/agent-chat/${encodeURIComponent(slug)}/chat`,
    {},
  )
    .openMarkers(conv, value, true, card)
    .catch(() => value);
}

export async function clawRequest<T>(path: string, init?: RequestInit): Promise<T> {
  // Central claw transport predates the dashboard's axios-only service rule.
  // eslint-disable-next-line local-rules/no-fetch-use-axios
  const res = await fetch(`${CLAW_API_BASE}${path}`, {
    credentials: 'include',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...init?.headers,
    },
  });

  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ClawApiError(res.status, body.error ?? `Request failed: ${res.status}`);
  }

  const body = (await res.json()) as T;
  rememberConfigs(body);
  return body;
}

/** Calls a standard `/api/v1` endpoint and unwraps its `{ success, data }` envelope. */
export async function clawApiRequest<T>(path: string, init: ClawApiRequestInit = {}): Promise<T> {
  const { userId, headers, texts, ...rest } = init;
  const body = await clawRequest<{ success: boolean; data: T }>(`/api/v1${path}`, {
    ...rest,
    headers: {
      ...(userId ? { 'x-user-id': userId } : {}),
      ...headers,
    },
  });
  return texts ? openClawTexts(body.data, texts) : body.data;
}
