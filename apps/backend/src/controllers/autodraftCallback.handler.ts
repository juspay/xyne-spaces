import { ContractError } from '@/framework/api';
import { logger } from '@/utils/logger';
import { db } from '@/database/client';
import { clearAutoDraftGeneratingFromCallback, persistAutoDraftFromCallback } from '@/bypassAcl/emailFetchServices';
import { claimAutoDraftRun, isAutoDraftRunPending } from '@/services/autoDraftRunStore';

/**
 * Claw's result for an auto-draft run (POST /api/internal/email/autodraft-callback/:conversationId/:channelId?runId=,
 * api/internal/s2s.controller.ts). Dropped unless it answers a run Spaces dispatched for this
 * conversation and channel (autoDraftRunStore). Throws ContractError for the 500.
 */
export async function handleAutoDraftCallback(
  params: { conversationId: string; channelId: string; runId?: string },
  body: unknown,
): Promise<{ success: true; persisted: boolean }> {
  const { conversationId, channelId, runId } = params;
  const payload = (body ?? {}) as {
    sessionId?: string;
    status?: string;
    result?: unknown;
    error?: string;
  };

  const { sessionId, status, error } = payload;
  const result = typeof payload.result === 'string' ? payload.result : '';

  logger.info('[AutoDraft] callback received', {
    mode: 'autodraft',
    conversationId,
    channelId,
    sessionId,
    status,
    resultLen: result.length,
  });

  const draft = status === 'completed' && result.trim() ? result : undefined;

  try {
    // Only a draft uses the run up: a failure writes nothing, so a later result of the run still counts.
    const checkRun = draft ? claimAutoDraftRun : isAutoDraftRunPending;
    const accepted = !!runId && (await checkRun({ conversationId, channelId, runId }));
    if (!accepted) {
      logger.warn('[AutoDraft] callback dropped: not a run waiting for this conversation and channel', {
        mode: 'autodraft',
        conversationId,
        channelId,
        sessionId,
        status,
        hasRunId: !!runId,
      });
      return { success: true, persisted: false };
    }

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
    if (!draft) {
      logger.warn('[AutoDraft] callback skip: non-success or empty result', {
        mode: 'autodraft',
        conversationId,
        channelId,
        sessionId,
        status,
        errorLen: typeof error === 'string' ? error.length : 0,
      });
      await clearAutoDraftGeneratingFromCallback(channel.workspaceId, conversationId);
      return { success: true, persisted: false };
    }

    await persistAutoDraftFromCallback(channel.workspaceId, {
      conversationId,
      channelId,
      summary: draft,
      sessionId,
    });

    return { success: true, persisted: true };
  } catch (err) {
    logger.error('[AutoDraft] callback failed', {
      mode: 'autodraft',
      conversationId,
      channelId,
      sessionId,
      error: err,
    });
    throw new ContractError(500, { success: false, error: 'failed to persist auto-draft' });
  }
}
