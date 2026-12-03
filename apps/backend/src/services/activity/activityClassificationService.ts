import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { ActivityClassification } from '@xyne/shared';

/**
 * Classifies activities (ACTIONABLE / FYI / SKIP). Only activities that do not come from a message
 * are classified (FYI). Message activities were classified by an LLM, which was removed with the
 * agent framework, so they stay PENDING; the prompt building that fed it was removed too, since
 * nothing ran it.
 */
export class ActivityClassificationService {

  async classifyActivity(activityId: string): Promise<{
    status: 'classified' | 'pending' | 'error' | 'skipped';
    classification?: ActivityClassification;
    confidence?: number | null;
    usedLLM?: boolean;
    reason?: string;
  }> {
    logger.debug('[ActivityClassification] Starting classification', { activityId });
    const activity = await db.activity.findUnique({
      where: { id: activityId },
    });

    if (!activity) {
      logger.warn('[ActivityClassification] Activity not found', { activityId });
      return { status: 'skipped', reason: 'not_found' };
    }

    if (activity.classification) {
      const pendingStates = new Set<ActivityClassification>([
        ActivityClassification.PENDING,
        ActivityClassification.PROCESSING,
      ]);
      if (!pendingStates.has(activity.classification as ActivityClassification)) {
        logger.debug('[ActivityClassification] Activity already classified, skipping', {
          activityId,
          classification: activity.classification,
        });
        return {
          status: 'skipped',
          reason: 'already_classified',
          classification: activity.classification as ActivityClassification,
        };
      }
    }

    if (activity.actionSource !== 'message') {
      await this.updateClassification(activity.id, ActivityClassification.FYI, null);
      return {
        status: 'classified',
        classification: ActivityClassification.FYI,
        confidence: null,
        usedLLM: false,
      };
    }

    logger.warn('[ActivityClassification] LLM classification is not available, leaving as PENDING', {
      activityId,
      workspaceId: activity.workspaceId,
    });
    return { status: 'pending', usedLLM: false, reason: 'llm_unavailable' };
  }

  async classifySpecialMentionAudience(params: {
    activityIds: string[];
    messageId: string;
    channelId: string;
    recipientUserIds: string[];
  }): Promise<{
    status: 'classified' | 'pending' | 'error' | 'skipped';
    classification?: ActivityClassification;
    confidence?: number | null;
    usedLLM?: boolean;
    reason?: string;
  }> {
    const { activityIds, messageId, channelId, recipientUserIds } = params;
    if (activityIds.length === 0 || recipientUserIds.length === 0) {
      return { status: 'skipped', reason: 'empty_audience' };
    }

    logger.warn('[ActivityClassification] LLM audience classification is not available, leaving as PENDING', {
      messageId,
      channelId,
      activityCount: activityIds.length,
    });
    return { status: 'pending', usedLLM: false, reason: 'llm_unavailable' };
  }

  private async updateClassification(
    activityId: string,
    classification: ActivityClassification,
    confidence: number | null
  ): Promise<void> {
    if (classification === ActivityClassification.SKIP) {
      logger.debug('[ActivityClassification] Deleting skipped activity', { activityId });
      await db.activity.deleteMany({ where: { id: activityId } });
      return;
    }
    logger.debug('[ActivityClassification] Persisting classification', {
      activityId,
      classification,
      confidence,
    });
    await db.activity.update({
      where: { id: activityId },
      data: {
        classification,
        classificationConfidence: confidence,
        classificationJobType: null,
      },
    });
    logger.debug('[ActivityClassification] Classification persisted', {
      activityId,
      classification,
      confidence,
    });
  }
}

export const activityClassificationService = new ActivityClassificationService();
