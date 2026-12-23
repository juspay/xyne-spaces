// A reply to the customer of a conversation (DLP spec section 11.5): whether it may carry real
// values, the scope its mail is built in, and the reveal log row once it has gone. The rewrite of
// the text itself is in egress.ts, which reads nothing from the database.
import { logger } from '@/utils/logger';
import { dlpConfigOf, dlpConfigured } from './dlpConfig';
import { replyScope, type DlpEgressCounts, type DlpEgressSubject, type DlpRestore, type ReplyScope } from './egress';
import { revealableTypesInConversation } from './grantService';
import { recordEgressRestore } from './revealAuditService';
import type { DlpEgressRestoreKind } from './types';

/**
 * The restore option for a reply to the customer of `conversationId`, or undefined when the reply
 * must carry placeholders: DLP is not enforcing in the workspace, this kind of reply is not in
 * `dlp.egressRestore`, there is no conversation, or the sender may see none of its values.
 *
 * `senderUserId` is the user who sends the reply: only the PII types they may see in the
 * conversation are restored, so sending a reply is never a way to read a value you cannot
 * reveal. Null is an automatic reply (an automation, an auto-acknowledgement): it has no reader
 * inside the system, so the same-conversation rule alone applies.
 */
export async function dlpRestoreFor(
  workspaceId: string | null | undefined,
  kind: DlpEgressRestoreKind,
  conversationId: string | null | undefined,
  senderUserId: string | null,
): Promise<DlpRestore | undefined> {
  if (!workspaceId || !conversationId || !dlpConfigured()) {
    return undefined;
  }
  try {
    const cfg = await dlpConfigOf(workspaceId);
    if (cfg.mode !== 'enforce' || !cfg.egressRestore.includes(kind)) {
      return undefined;
    }
    if (senderUserId === null) {
      return { mode: 'restore', conversationId };
    }
    const types = await revealableTypesInConversation(senderUserId, conversationId, workspaceId);
    if (types === 'ALL') {
      return { mode: 'restore', conversationId };
    }
    return types.length > 0 ? { mode: 'restore', conversationId, piiTypes: types } : undefined;
  } catch (error) {
    // Configuration could not be read: the safe answer is placeholders.
    logger.warn('[dlp] restore setting could not be read; sending placeholders', { workspaceId, error: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}

/** What a send is about, for the reveal log. */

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

/**
 * One reply to the customer of a conversation. `run` makes a provider call so that the mail built
 * inside it carries real values where the workspace allows it; `finish` writes the reveal log row
 * once the reply has gone. Only the mail builders (services/email/unreadableMail) and
 * mailEgressValue read this scope: any other request made inside `run` (an AI call, a webhook)
 * still goes out with placeholders unless it passes `dlp` itself. Keep `run` to the provider call.
 */
export async function beginCustomerReplyDlp(
  reply: DlpEgressSubject & { kind: DlpEgressRestoreKind; conversationId: string | null | undefined },
): Promise<{ run: <T>(send: () => Promise<T>) => Promise<T>; finish: () => Promise<void> }> {
  const { kind, conversationId, ...subject } = reply;
  const restore = await dlpRestoreFor(subject.workspaceId, kind, conversationId, subject.actorUserId);
  const scope: ReplyScope = { workspaceId: subject.workspaceId, ...(restore && { restore }), totals: { restored: 0, placeholders: 0, degraded: false } };
  return {
    run: send => replyScope.run(scope, send),
    finish: () => auditDlpEgress(subject, scope.totals),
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
