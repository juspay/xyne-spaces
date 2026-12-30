import { isCiphertextValue } from '@xyne/shared';
import { executionTopic } from '@xyne/workflow-sdk';
import { logger } from '@/utils/logger';
import type { PublishListener } from '@/workflowsV2/adapters/event-bus';
import type { PrismaPersistenceAdapter } from '@/workflowsV2/adapters/persistence';
import { failureCard } from '../adapters/spaces/cards';
import { findRunThread, runUrl, spacesChatAdapter } from '../adapters/spaces/spacesChatAdapter';

/** Posts a card in the thread a run was started from when the run fails. */
export function workflowChatEvents(persistence: Pick<PrismaPersistenceAdapter, 'findFailedStep'>): PublishListener {
  return async (topic, { event }) => {
    if (event !== 'execution_failed') return;
    const executionId = topic.slice(executionTopic('').length);
    try {
      const thread = await findRunThread(executionId);
      if (!thread) return;
      const failed = await persistence.findFailedStep(executionId);
      const card = failureCard({
        executionId,
        runUrl: runUrl(thread, executionId),
        reason: isCiphertextValue(failed?.error) ? undefined : failed?.error,
        failedStep: failed?.stepName,
      });
      await spacesChatAdapter.postAsBot(thread, card);
    } catch (error) {
      logger.error('[workflow-chat] could not post the failure card', { executionId, error });
    }
  };
}
