/**
 * Gmail poll mode (GOOGLE_PUBSUB_DELIVERY_MODE=poll): what one poll of one mailbox does.
 *
 * No runtime imports, so the decisions can be unit tested without a database or Redis;
 * gmailPollWorker passes the real lookups in as deps.
 */

import type { DbExternalSource } from '@/database/db';
import type { RefetchResult } from '../../core/baseRefetch';
import type { GmailMessageData } from './types';

export interface CatchUpOptions {
  /** Leave a sent message this recent for a later run, so the desk stores its own reply first. */
  sentSettleMs?: number;
  /** Skip messages the desk has already stored as outgoing, instead of fetching them again. */
  skipStoredOutgoing?: boolean;
  /** No info logs when there is nothing new. */
  quietWhenEmpty?: boolean;
  /** Checked between messages; false stops the run and holds the cursor. */
  shouldContinue?: () => boolean;
}

export interface CatchUpResult extends RefetchResult {
  /** Messages left for a later run. The cursor is held while there are any. */
  deferred: number;
}

/** A reply is stored after Gmail accepts it, so a poll in between would record it as incoming mail. */
export const SENT_SETTLE_MS = 60_000;

export const POLL_CATCH_UP_OPTIONS = {
  sentSettleMs: SENT_SETTLE_MS,
  skipStoredOutgoing: true,
  quietWhenEmpty: true,
} as const satisfies CatchUpOptions;

const BACKOFF_MAX_MS = 5 * 60_000;

// One-off DL member backfills of a person's own mailbox; never synced continuously.
const TEMPORARY_SOURCE = /^google-dl-sync/;

export const GMAIL_SOURCE_TYPES = ['google', 'google-channel-email'];

export function isPollableSource(
  source: Pick<DbExternalSource, 'name' | 'sourceType' | 'credentials' | 'workspaceId'>,
): boolean {
  if (!GMAIL_SOURCE_TYPES.includes(source.sourceType)) return false;
  return !TEMPORARY_SOURCE.test(source.name) && !!source.credentials && !!source.workspaceId;
}

export function isUnsettledSent(
  message: Pick<GmailMessageData, 'labelIds' | 'internalDate'>,
  settleMs: number,
  now: number,
): boolean {
  if (!message.labelIds?.includes('SENT')) return false;
  const sentAt = Number(message.internalDate);
  // Absolute, so a date far in the future cannot hold the cursor forever.
  return Number.isFinite(sentAt) && Math.abs(now - sentAt) < settleMs;
}

/** Wait before the next poll of a mailbox after `failures` failed polls in a row. */
export function pollBackoffMs(failures: number, intervalMs: number): number {
  return Math.min(intervalMs * 2 ** Math.min(failures, 10), Math.max(BACKOFF_MAX_MS, intervalMs));
}

export type PollOutcome =
  | { status: 'skipped'; reason: string }
  | { status: 'seeded'; reason: 'no-cursor' | 'cursor-expired' }
  | { status: 'synced'; result: CatchUpResult }
  | { status: 'disconnected'; error: string }
  | { status: 'failed'; error: string };

export interface PollDeps {
  /** Read after the mailbox lock is held, so the cursor is current. */
  loadSource(sourceId: string): Promise<DbExternalSource | null>;
  currentHistoryId(source: DbExternalSource): Promise<string>;
  catchUp(source: DbExternalSource, cursor: string): Promise<CatchUpResult>;
  seedCursor(source: DbExternalSource, historyId: string, reason: 'no-cursor' | 'cursor-expired'): Promise<void>;
  isCursorExpired(error: unknown): boolean;
  isPermanentAuthError(error: Error): boolean;
  disconnect(sourceId: string, error: string): Promise<void>;
}

export async function pollMailbox(sourceId: string, deps: PollDeps): Promise<PollOutcome> {
  const source = await deps.loadSource(sourceId);
  if (!source || !source.isActive) return { status: 'skipped', reason: 'inactive-source' };
  if (!isPollableSource(source)) return { status: 'skipped', reason: 'not-pollable' };

  try {
    if (!source.lastSyncCursor) {
      await deps.seedCursor(source, await deps.currentHistoryId(source), 'no-cursor');
      return { status: 'seeded', reason: 'no-cursor' };
    }
    try {
      return { status: 'synced', result: await deps.catchUp(source, source.lastSyncCursor) };
    } catch (error) {
      if (!deps.isCursorExpired(error)) throw error;
      await deps.seedCursor(source, await deps.currentHistoryId(source), 'cursor-expired');
      return { status: 'seeded', reason: 'cursor-expired' };
    }
  } catch (error) {
    const asError = error instanceof Error ? error : new Error(String(error));
    if (!deps.isPermanentAuthError(asError)) return { status: 'failed', error: asError.message };

    // Someone may have reconnected during this run; only the credentials that failed are dead.
    const current = await deps.loadSource(sourceId);
    if (!current?.isActive || current.credentials !== source.credentials) {
      return { status: 'skipped', reason: 'credentials-changed' };
    }
    await deps.disconnect(sourceId, asError.message);
    return { status: 'disconnected', error: asError.message };
  }
}

/** Whether the mailbox should wait longer than usual before its next poll. */
export function isFailedPoll(outcome: PollOutcome): boolean {
  return outcome.status === 'failed' || (outcome.status === 'synced' && outcome.result.errors.length > 0);
}
