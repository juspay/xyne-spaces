import { readSourceOk } from '@/services/migrationGateway';

/**
 * Slack Web API reads for the self-serve migration, through the migration gateway when it is on
 * (see services/migrationGateway): the egress proxy calls Slack and encrypts what people wrote
 * (the encryption service's slack reply rules), so ids, people, channel names and cursors stay
 * readable and message text reaches only `ingest`. Off, the same call goes to Slack directly.
 */

/** A Slack answer with `ok: false`, shaped as the Slack SDK's API errors (`data.error`), which callers match on. */
export class SlackApiError extends Error {
  readonly data: { error: string };

  constructor(readonly method: string, code: string) {
    super(`An API error occurred: ${code}`);
    this.name = 'SlackApiError';
    this.data = { error: code };
  }
}

export type SlackAnswer = { ok: boolean; error?: string; response_metadata?: { next_cursor?: string } };

type SlackParams = Record<string, string | number | boolean | undefined>;

const LOG_PREFIX = '[SlackMigration][slack-api]';

/** Calls Slack `method` with `params` (a GET; Slack reads its parameters from the query). Throws `SlackApiError` on `ok: false`. */
export async function slackApi<T extends object>(token: string, method: string, params: SlackParams = {}): Promise<T & SlackAnswer> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) query.set(key, String(value));
  }
  const qs = query.toString();
  const answer = await readSourceOk('slack', { path: `/${method}${qs ? `?${qs}` : ''}`, method: 'GET', slackToken: token }, method, LOG_PREFIX);
  const body = answer.body as T & SlackAnswer;
  if (!body || typeof body !== 'object' || body.ok !== true) {
    throw new SlackApiError(method, (body && typeof body === 'object' && body.error) || 'invalid_response');
  }
  return body;
}

/** The cursor of the next page, if any. */
export const nextCursor = (answer: SlackAnswer): string | undefined => answer.response_metadata?.next_cursor || undefined;

/** The timestamps of a conversation's pinned messages (pins.list: only the pins' ids are read). */
export async function slackPinnedTimestamps(token: string, channelId: string): Promise<Set<string>> {
  const answer = await slackApi<{ items?: Array<{ type?: string; message?: { ts?: string } }> }>(token, 'pins.list', { channel: channelId });
  const pinned = new Set<string>();
  for (const item of answer.items ?? []) {
    if (item.type === 'message' && item.message?.ts) pinned.add(item.message.ts);
  }
  return pinned;
}
