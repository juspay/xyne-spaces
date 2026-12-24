import { config } from '@/config/env';
import { repositories } from '@/database/repositories';
import { logger } from '@/utils/logger';
import type { RunListener } from '@/workflowsV2/adapters/persistence';
import { chosenLabel, gateActions, readForm } from './forms';
import { chatInputSchema } from './types';
import type { ChatAdapter, ChatThread } from './types';

export const runUrl = (workspaceId: string, executionId: string): string =>
  `${config.frontendUrl}/${workspaceId}/workflows/runs/${executionId}`;

/** The thread of a run started from chat, or null for any other run. */
export async function findRunThread(
  executionId: string,
  adapters: readonly ChatAdapter[]
): Promise<{ adapter: ChatAdapter; thread: ChatThread; runUrl: string } | null> {
  const run = await repositories.workflowExecutions.findById(executionId);
  const chat = run?.context ? JSON.parse(run.context).trigger?.chat : undefined;
  const { data: input } = chatInputSchema.safeParse(chat);
  const adapter = adapters.find((a) => a.platform === input?.platform);
  if (!run || !input || !adapter) {
    return null;
  }
  const thread = { ...input, workspaceId: run.workspaceId };
  return { adapter, thread, runUrl: runUrl(run.workspaceId, executionId) };
}

/** Posts a run's questions, their answers and its failure into its thread. A failed post never fails the run. */
export function workflowChatRunListener(adapters: readonly ChatAdapter[]): RunListener {
  return {
    async personAsked(executionId, nodePath, question) {
      try {
        const found = await findRunThread(executionId, adapters);
        if (found) {
          const gate = { executionId, nodePath, pause: question, runUrl: found.runUrl };
          await found.adapter.postGate(found.thread, gate);
        }
      } catch (error) {
        logger.error('[workflow-chat] could not post a question', { executionId, nodePath, error });
      }
    },

    async personAnswered(answer, question) {
      const { executionId } = answer;
      const { nodePath, action: pressed, changes } = answer.data;
      try {
        const found = await findRunThread(executionId, adapters);
        if (found) {
          const action = gateActions(question).find((a) => a.key === pressed.key);
          const label = action && chosenLabel(question, action);
          const sent = Object.fromEntries(changes.map((change) => [change.field, change.after]));
          const { shown: fields } = readForm(question.form?.fields ?? [], sent, false);
          const person = answer.actor && (await repositories.users.findById(answer.actor.userId));
          const by = person?.name ? `by ${person.name}` : '';
          const status = label ? [label, by].filter(Boolean).join(' · ') : `Answered ${by}`.trim();
          const gate = { executionId, nodePath, pause: question, runUrl: found.runUrl };
          await found.adapter.closeGate(found.thread, gate, { status, fields });
        }
      } catch (error) {
        logger.error('[workflow-chat] could not close a question', {
          executionId,
          nodePath,
          error,
        });
      }
    },

    async runFailed(executionId, reason, failedStep) {
      try {
        const found = await findRunThread(executionId, adapters);
        if (found) {
          const run = {
            executionId,
            runUrl: found.runUrl,
            ...(reason ? { reason } : {}),
            ...(failedStep ? { failedStep: failedStep.stepName } : {}),
          };
          await found.adapter.postFailure(found.thread, run);
        }
      } catch (error) {
        logger.error('[workflow-chat] could not post the failure', { executionId, error });
      }
    },
  };
}
