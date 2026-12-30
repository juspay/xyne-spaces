// A reply to the customer of a conversation (DLP spec section 11.5): whether it may carry real
// values, the scope its mail is built in, and the reveal log row once it has gone. The rewrite of
// the text itself is in egress.ts, which reads nothing from the database.
import { DLP_PII_TYPES } from '@xyne/transform/utils/dlpTokens';
import { logger } from '@/utils/logger';
import { dlpConfigOf, dlpConfigured } from './dlpConfig';
import { replyScope, type DlpEgressCounts, type DlpEgressSubject, type DlpRestore, type ReplyScope } from './egress';
import { revealableTypesInConversation } from './grantService';
import { recordEgressRestore } from './revealAuditService';
import type { DlpEgressRestoreKind } from './types';

/**
 * The restore option for a reply to the customer of `conversationId`, or undefined when the reply
 * must carry placeholders: DLP is not enforcing in the workspace, this kind of reply is not in
 * `dlp.egressRestore`, there is no conversation, or the acting user may see none of its values.
 *
 * `actorUserId` is the user the reply is sent for, and it is always named. A person: only the PII
 * types they may see in the conversation are restored, so sending a reply is never a way to read
 * a value you cannot reveal. An automatic send names the user it acts for (the automation's
 * creator, the call's organiser, the desk owner). A bot, app or agent user gets every type, but
 * only as a participant of the conversation's channel. The types are always written out.
 */
export async function dlpRestoreFor(
  workspaceId: string | null | undefined,
  kind: DlpEgressRestoreKind,
  conversationId: string | null | undefined,
  actorUserId: string,
): Promise<DlpRestore | undefined> {
  if (!workspaceId || !conversationId || !actorUserId || !dlpConfigured()) {
    return undefined;
  }
  try {
    const cfg = await dlpConfigOf(workspaceId);
    if (cfg.mode !== 'enforce' || !cfg.egressRestore.includes(kind)) {
      return undefined;
    }
    const types = await revealableTypesInConversation(actorUserId, conversationId, workspaceId);
    if (types === 'ALL') {
      return { mode: 'restore', conversationId, piiTypes: [...DLP_PII_TYPES] };
    }
    return types.length > 0 ? { mode: 'restore', conversationId, piiTypes: types } : undefined;
  } catch (error) {
    // Configuration could not be read: the safe answer is placeholders.
    logger.warn('[dlp] restore setting could not be read; sending placeholders', { workspaceId, error: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}

/** How a send ended: it went out, or it failed after the text was handed over. */
export type DlpEgressOutcome = 'sent' | 'failed';

/**
 * The reveal log row for a send that carried real values (basis EGRESS), with how it ended. A row
 * is written when values were restored, and also when a restore was asked for and the send
 * failed: the values may have left before the failure, and the counts may then be unknown (0).
 * Nothing is written for a send that restored nothing and went out. A failure to write is logged
 * and never fails or repeats the send.
 */
export async function auditDlpEgress(
  subject: DlpEgressSubject,
  counts: DlpEgressCounts | undefined | null,
  outcome: DlpEgressOutcome = 'sent',
  restoreAsked = false,
): Promise<void> {
  const restored = counts?.restored ?? 0;
  if (restored <= 0 && !(outcome === 'failed' && restoreAsked)) {
    return;
  }
  const { destination, ...entry } = subject;
  try {
    await recordEgressRestore(entry, { destination, outcome, restored, placeholders: counts?.placeholders ?? 0, degraded: counts?.degraded ?? false });
  } catch (error) {
    logger.error('[dlp] could not record an outbound restore', { workspaceId: subject.workspaceId, destination, error: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * One reply to the customer of a conversation. `run` makes a provider call so that the mail built
 * inside it carries real values where the workspace allows it; `finish` writes the reveal log row
 * once the reply has gone. A call that fails inside `run` is logged there, as failed, before the
 * error goes on. Only the mail builders (services/email/unreadableMail) and mailEgressValue read
 * this scope: any other request made inside `run` (an AI call, a webhook) still goes out with
 * placeholders unless it passes `dlp` itself. Keep `run` to the provider call.
 */
export async function beginCustomerReplyDlp(
  reply: DlpEgressSubject & { kind: DlpEgressRestoreKind; conversationId: string | null | undefined },
): Promise<{ run: <T>(send: () => Promise<T>) => Promise<T>; finish: () => Promise<void> }> {
  const { kind, conversationId, ...subject } = reply;
  const restore = await dlpRestoreFor(subject.workspaceId, kind, conversationId, subject.actorUserId);
  const scope: ReplyScope = { workspaceId: subject.workspaceId, ...(restore && { restore }), totals: { restored: 0, placeholders: 0, degraded: false } };
  return {
    run: async send => {
      try {
        return await replyScope.run(scope, send);
      } catch (error) {
        await auditDlpEgress(subject, scope.totals, 'failed', Boolean(restore));
        throw error;
      }
    },
    finish: () => auditDlpEgress(subject, scope.totals, 'sent', Boolean(restore)),
  };
}

/** beginCustomerReplyDlp for a reply that is one call. */
export async function withCustomerReplyDlp<T>(
  reply: DlpEgressSubject & { kind: DlpEgressRestoreKind; conversationId: string | null | undefined },
  send: () => Promise<T>,
): Promise<T> {
  const scope = await beginCustomerReplyDlp(reply);
  const result = await scope.run(send);
  await scope.finish();
  return result;
}
