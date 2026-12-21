// DLP for text that leaves the system (DLP spec sections 11.3 and 11.5).
//
// A token string never leaves. Every outbound text goes out in one of two modes:
//   placeholder (default)  each token becomes `[TYPE]`
//   restore                a reply to the customer: a token whose origin channel is the
//                          conversation's channel becomes its real value, any other a placeholder
//
// Sends through the egress gateway are handled inside the encryption service (`seal-event` and
// the mail compose templates, which call the transformer). This file is the same logic for the
// direct path: a send when the gateway is off, a sender that does not use sendExternal, and reply
// subjects. Nothing here logs a text, a token or a value.
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  rewriteDlpForEgress,
  rewriteDlpInValue,
  type DlpDetokenize,
  type DlpEgressMode,
} from '@xyne/transform/utils/dlpTokens';
import { logger } from '@/utils/logger';
import { dlpClient } from './dlpClient';
import { dlpConfigOf, dlpConfigured } from './dlpConfig';
import { dlpMetrics } from './dlpMetrics';
import { recordEgressRestore } from './revealAuditService';
import type { DlpEgressRestoreKind } from './types';

/** What a customer-reply sender passes to ask for real values. Anything else gets placeholders. */
export interface DlpRestore {
  mode: 'restore';
  /** The channel of the conversation being replied to: only its own tokens are restored. */
  originChannelId: string;
}

export interface DlpEgressCounts {
  restored: number;
  placeholders: number;
  /** Restore was asked for but the values could not be fetched: placeholders went out instead. */
  degraded: boolean;
}

export interface DlpEgressOptions {
  workspaceId: string;
  mode: DlpEgressMode;
  originChannelId?: string;
}

const DETOKENIZE_TIMEOUT_MS = 3000;

/** The lookup for restore mode, with the backend's key; undefined when there is nothing to ask. */
function detokenizer(opts: DlpEgressOptions): DlpDetokenize | undefined {
  const { workspaceId, originChannelId } = opts;
  if (opts.mode !== 'restore' || !originChannelId || !dlpConfigured()) {
    return undefined;
  }
  return async tokens => {
    const started = Date.now();
    let status = 'ok';
    try {
      const { results } = await dlpClient.detokenize({ workspaceId, tokens, originChannelId }, DETOKENIZE_TIMEOUT_MS);
      return new Map(results.flatMap(result => ('value' in result ? [[result.token, result.value] as const] : [])));
    } catch (error) {
      status = 'error';
      throw error;
    } finally {
      dlpMetrics.serviceRequest('/v1/detokenize', status, Date.now() - started);
    }
  };
}

const note = (opts: DlpEgressOptions, counts: DlpEgressCounts, destination: string): void => {
  if (counts.restored === 0 && counts.placeholders === 0) {
    return;
  }
  dlpMetrics.egress(opts.mode, destination, counts.degraded ? 'degraded' : counts.restored > 0 ? 'restored' : 'placeholder');
  if (counts.degraded) {
    logger.warn('[dlp] restore degraded to placeholders', { workspaceId: opts.workspaceId, destination, placeholders: counts.placeholders });
  }
};

/** One text as it leaves: placeholders, or real values for a customer reply. Never throws. */
export async function applyDlpForEgress(text: string, opts: DlpEgressOptions, destination = 'direct'): Promise<{ text: string } & DlpEgressCounts> {
  if (typeof text !== 'string' || !text.includes('dlp1')) {
    return { text, restored: 0, placeholders: 0, degraded: false };
  }
  const { results, degraded } = await rewriteDlpForEgress([text], opts.mode, detokenizer(opts));
  const out = { text: results[0].text, restored: results[0].restored, placeholders: results[0].placeholders, degraded };
  note(opts, out, destination);
  return out;
}

/** The same for every string inside a request body (JSON-like), with one lookup for all of them. */
export async function applyDlpToBody<T>(body: T, opts: DlpEgressOptions, destination = 'direct'): Promise<{ body: T } & DlpEgressCounts> {
  const { value, ...counts } = await rewriteDlpInValue(body, opts.mode, detokenizer(opts));
  note(opts, counts, destination);
  return { body: value, ...counts };
}

/**
 * The restore option for a reply to the customer of a conversation in `channelId`, or undefined
 * when the reply must carry placeholders: DLP is not enforcing in the workspace, this kind of
 * reply is not in `dlp.egressRestore`, or the conversation has no channel.
 */
export async function dlpRestoreFor(workspaceId: string | null | undefined, kind: DlpEgressRestoreKind, channelId: string | null | undefined): Promise<DlpRestore | undefined> {
  if (!workspaceId || !channelId || !dlpConfigured()) {
    return undefined;
  }
  try {
    const cfg = await dlpConfigOf(workspaceId);
    return cfg.mode === 'enforce' && cfg.egressRestore.includes(kind) ? { mode: 'restore', originChannelId: channelId } : undefined;
  } catch (error) {
    // Configuration could not be read: the safe answer is placeholders.
    logger.warn('[dlp] restore setting could not be read; sending placeholders', { workspaceId, error: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}

/** What a send is about, for the reveal log. */
export interface DlpEgressSubject {
  workspaceId: string;
  /** The sending user, or null for an automatic send. */
  actorUserId: string | null;
  entityType: string;
  entityId: string;
  destination: string;
}

/**
 * The reveal log row for a send that carried real values (basis EGRESS); nothing is written when
 * none was restored. A failure to write is logged and does not fail the send, which has already
 * happened.
 */
export async function auditDlpEgress(subject: DlpEgressSubject, counts: DlpEgressCounts | undefined | null): Promise<void> {
  if (!counts || counts.restored <= 0) {
    return;
  }
  const { destination, ...entry } = subject;
  try {
    await recordEgressRestore(entry, { destination, restored: counts.restored, placeholders: counts.placeholders, degraded: counts.degraded });
  } catch (error) {
    logger.error('[dlp] could not record an outbound restore', { workspaceId: subject.workspaceId, destination, error: error instanceof Error ? error.message : String(error) });
  }
}

// ── replies to the customer ─────────────────────────────────────────────────────────────────

interface ReplyScope {
  workspaceId: string;
  restore?: DlpRestore;
  totals: DlpEgressCounts;
}
const replyScope = new AsyncLocalStorage<ReplyScope>();

/**
 * One reply to the customer of a conversation. `run` makes a provider call so that the mail built
 * inside it carries real values where the workspace allows it; `finish` writes the reveal log row
 * once the reply has gone. Only the mail builders (services/email/unreadableMail) and
 * mailEgressValue read this scope: any other request made inside `run` (an AI call, a webhook)
 * still goes out with placeholders unless it passes `dlp` itself. Keep `run` to the provider call.
 */
export async function beginCustomerReplyDlp(
  reply: DlpEgressSubject & { kind: DlpEgressRestoreKind; channelId: string | null | undefined },
): Promise<{ run: <T>(send: () => Promise<T>) => Promise<T>; finish: () => Promise<void> }> {
  const { kind, channelId, ...subject } = reply;
  const restore = await dlpRestoreFor(subject.workspaceId, kind, channelId);
  const scope: ReplyScope = { workspaceId: subject.workspaceId, ...(restore && { restore }), totals: { restored: 0, placeholders: 0, degraded: false } };
  return {
    run: send => replyScope.run(scope, send),
    finish: () => auditDlpEgress(subject, scope.totals),
  };
}

/** beginCustomerReplyDlp for a reply that is one call. */
export async function withCustomerReplyDlp<T>(
  reply: DlpEgressSubject & { kind: DlpEgressRestoreKind; channelId: string | null | undefined },
  send: () => Promise<T>,
): Promise<T> {
  const scope = await beginCustomerReplyDlp(reply);
  const result = await scope.run(send);
  await scope.finish();
  return result;
}

/**
 * How the mail being built right now treats DLP tokens: restore inside a customer reply that is
 * allowed to, placeholders everywhere else. `totals` collects the counts for the reveal log.
 */
export function currentMailEgress(): { restore?: DlpRestore; totals: DlpEgressCounts } {
  const scope = replyScope.getStore();
  return scope ? { ...(scope.restore && { restore: scope.restore }), totals: scope.totals } : { totals: { restored: 0, placeholders: 0, degraded: false } };
}

/** Plain mail parts (JSON-like) as they leave, by the rule of currentMailEgress. */
export async function mailEgressValue<T>(value: T, workspaceId: string | null | undefined, destination: string): Promise<T> {
  const { restore, totals } = currentMailEgress();
  const useRestore = restore && workspaceId ? restore : undefined;
  const out = await applyDlpToBody(
    value,
    { workspaceId: workspaceId ?? '', mode: useRestore ? 'restore' : 'placeholder', ...(useRestore && { originChannelId: useRestore.originChannelId }) },
    destination,
  );
  totals.restored += out.restored;
  totals.placeholders += out.placeholders;
  totals.degraded ||= out.degraded;
  return out.body;
}
