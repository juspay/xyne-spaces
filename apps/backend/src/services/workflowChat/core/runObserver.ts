import { isCiphertextValue } from '@xyne/shared';
import { logger } from '@/utils/logger';
import type { RunListener } from '@/workflowsV2/adapters/persistence';
import { failureCard } from '../adapters/spaces/cards';
import { findRunThread, runUrl, spacesChatAdapter } from '../adapters/spaces/spacesChatAdapter';

export const workflowChatRunListener: RunListener = {
  async runFailed(executionId, reason, failedStep) {
    try {
      const thread = await findRunThread(executionId);
      if (thread) {
        const run = { executionId, runUrl: runUrl(thread, executionId), reason: isCiphertextValue(reason) ? undefined : reason, failedStep };
        await spacesChatAdapter.postAsBot(thread, failureCard(run));
      }
    } catch (error) {
      logger.error('[workflow-chat] could not post the failure card', { executionId, error });
    }
  },
};
