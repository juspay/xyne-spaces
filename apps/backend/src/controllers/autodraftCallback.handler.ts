import { ContractError } from '@/framework/api';
import { logger } from '@/utils/logger';
import { db } from '@/database/client';
import { clearAutoDraftGeneratingFromCallback, persistAutoDraftFromCallback } from '@/bypassAcl/emailFetchServices';

/**
 * Claw's result for an auto-draft run (POST /api/internal/email/autodraft-callback/:conversationId/:channelId,
 * api/internal/s2s.controller.ts). Throws ContractError for the 500.
 */
export async function handleAutoDraftCallback(
  params: { conversationId: string; channelId: string },
  body: unknown,
): Promise<{ success: true; persisted: boolean }> {
  const { conversationId, channelId } = params;
  const payload = (body ?? {}) as {
    sessionId?: string;
    status?: string;
    result?: string;
    error?: string;
  };

  const { sessionId, status, result, error } = payload;

  logger.info('[AutoDraft] callback received', {
    mode: 'autodraft',
    conversationId,
    channelId,
    sessionId,
    status,
    resultLen: result?.length ?? 0,
  });

  try {
    // Webhook callback → no HTTP tenant scope. Resolve the channel's workspace and run the writes
    // (email_drafts create in persistAutoDraft) inside a tenant context so workspaceId is stamped.
    // The channel MUST exist for this callback to be meaningful — fail loud (alertable error log +
    // throw, caught below as 500) rather than silently persist an untenanted draft.
    const channel = await db.channel.findUnique({
      where: { id: channelId },
      select: { workspaceId: true },
    });
    if (!channel?.workspaceId) {
      logger.error('[AutoDraft] callback: channel not found or missing workspaceId — cannot scope draft write', {
        mode: 'autodraft',
        conversationId,
        channelId,
        sessionId,
        channelFound: !!channel,
      });
      throw new Error(`AutoDraft callback: channel ${channelId} not found or has no workspaceId`);
    }
    if (status !== 'completed' || !result || !result.trim()) {
      logger.warn('[AutoDraft] callback skip: non-success or empty result', {
        mode: 'autodraft',
        conversationId,
        channelId,
        sessionId,
        status,
        error,
      });
      await clearAutoDraftGeneratingFromCallback(channel.workspaceId, conversationId);
      return { success: true, persisted: false };
    }

    // Throws when the write fails (500 below); false when it was deliberately skipped.
    const persisted = await persistAutoDraftFromCallback(channel.workspaceId, {
      conversationId,
      channelId,
      summary: result,
      sessionId,
    });

    return { success: true, persisted };
  } catch (err) {
    logger.error('[AutoDraft] callback failed', {
      mode: 'autodraft',
      conversationId,
      channelId,
      sessionId,
      error: err instanceof Error ? err.name : typeof err,
    });
    throw new ContractError(500, { success: false, error: 'failed to persist auto-draft' });
  }
}
