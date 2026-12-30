import { ContractError } from '@/framework/api';
import { logger } from '@/utils/logger';
import { db } from '@/database/client';
import { clearAutoDraftGeneratingFromCallback, persistAutoDraftFromCallback } from '@/bypassAcl/emailFetchServices';
import { aloneWithAutoDraftRun, autoDraftRunWorkspace, claimAutoDraftRun, isAutoDraftRunPending } from '@/services/autoDraftRunStore';
import type { ClawRunResult } from '@/services/clawRunResult';

/** The workspace recorded for the run this callback answers. 410 for a run that isn't waiting. */
export async function waitingAutoDraftRun(input: { params: unknown; query: unknown }): Promise<{ workspaceId: string }> {
  // Both checked against the route's contract before this runs.
  const target = input.params as { conversationId: string; channelId: string };
  const { runId } = input.query as { runId?: string };
  const workspaceId = runId ? await autoDraftRunWorkspace({ ...target, runId }) : null;
  if (!workspaceId) throw new ContractError(410, { success: false, error: 'not a waiting run' });
  return { workspaceId };
}

/**
 * Claw's result for an auto-draft run (POST /api/internal/email/autodraft-callback/:conversationId/:channelId?runId=,
 * api/internal/s2s.controller.ts). Dropped unless it answers a run Spaces dispatched for this
 * conversation and channel (autoDraftRunStore). Throws ContractError: 500 when the draft isn't saved,
 * 503 while another delivery of it is being saved.
 */
export async function handleAutoDraftCallback(
  params: { conversationId: string; channelId: string; runId?: string },
  body: ClawRunResult & { sessionId?: string },
): Promise<{ success: true; persisted: boolean }> {
  const done = await aloneWithAutoDraftRun(params.runId ?? '', () => saveDraft(params, body));
  if (!done) throw new ContractError(503, { success: false, error: 'this result is being saved' });
  return done.value;
}

async function saveDraft(
  params: { conversationId: string; channelId: string; runId?: string },
  body: ClawRunResult & { sessionId?: string },
): Promise<{ success: true; persisted: boolean }> {
  const { conversationId, channelId, runId } = params;
  const { sessionId, status, result, error } = body;

  logger.info('[AutoDraft] callback received', {
    mode: 'autodraft',
    conversationId,
    channelId,
    sessionId,
    status,
    hasResult: !!result,
  });

  const draft = status === 'completed' ? result : undefined;

  try {
    const run = runId ? { conversationId, channelId, runId } : null;
    if (!run || !(await isAutoDraftRunPending(run))) {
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
        hasError: !!error,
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
    // Only a saved draft uses the run up: a later result of a failed run still counts.
    await claimAutoDraftRun(run).catch((err: unknown) => logger.warn('[AutoDraft] callback: run not cleared', { conversationId, error: err }));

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
