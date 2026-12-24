import { ShareableEntityType } from '@xyne/shared';
import { BuiltinTriggerType, WorkflowStatus } from '@xyne/workflow-sdk';
import type { PauseState } from '@xyne/workflow-sdk';
import { appResourceAccessService } from '@/services/appResourceAccessService';
import { logger } from '@/utils/logger';
import { persistence, workflowRuntime } from '@/workflowsV2/runtime';
import type { XyneCtx } from '@/workflowsV2/types';
import { readNameFromMetadata } from '@/workflowsV2/utils';
import { answerLines, chosenLabel, gateActions, readForm, triggerFields } from './forms';
import { runUrl } from './runObserver';
import type { ChatAdapter, ChatThread, ChatWorkflow } from './types';

/** Starts and answers workflows from chat, as the person, on any platform. */
class WorkflowChatService {
  /** The workflows attached to the app that this person can start. */
  async listWorkflows(ctx: XyneCtx, installedAppId: string): Promise<ChatWorkflow[]> {
    const ids = await appResourceAccessService.listAttachedIds({
      workspaceId: ctx.workspaceId,
      installedAppId,
      entityType: ShareableEntityType.WORKFLOW,
    });
    const workflows = await Promise.all(ids.map((id) => this.readWorkflow(ctx, id)));
    return workflows.filter((workflow) => workflow !== null);
  }

  async getWorkflow(ctx: XyneCtx, installedAppId: string, id: string): Promise<ChatWorkflow> {
    const workflow = (await this.listWorkflows(ctx, installedAppId)).find((w) => w.id === id);
    if (!workflow) {
      throw new Error('This workflow cannot be started from this app.');
    }
    return workflow;
  }

  async start(
    ctx: XyneCtx,
    adapter: ChatAdapter,
    place: { installedAppId: string; channelId: string },
    workflowId: string,
    answers: Record<string, unknown>
  ): Promise<void> {
    const workflow = await this.getWorkflow(ctx, place.installedAppId, workflowId);
    const { values, shown } = readForm(workflow.fields, answers, true);
    const intro = [`/workflow **${workflow.name}**`, ...answerLines(shown)].join('\n\n');
    const chat = await adapter.openThread(place, ctx.userId, intro);
    const executionId = await workflowRuntime.triggerManual(ctx, workflowId, { ...values, chat });
    const link = `[Open the run](${runUrl(ctx.workspaceId, executionId)})`;
    const thread = { ...chat, workspaceId: ctx.workspaceId };
    await adapter.postMessage(thread, `Started. Questions and approvals will come here. ${link}`);
  }

  async answer(
    ctx: XyneCtx,
    adapter: ChatAdapter,
    thread: ChatThread,
    gate: { executionId: string; nodePath: string },
    actionKey: string,
    answers: Record<string, unknown>
  ): Promise<void> {
    const step = await persistence.getStep(gate.executionId, gate.nodePath);
    const pause: PauseState | undefined =
      step?.status === 'EXTERNAL_WAIT' ? JSON.parse(step.data ?? '{}').pauseState : undefined;
    const action = pause && gateActions(pause).find((a) => a.key === actionKey);
    if (!pause || !action) {
      throw new Error('This was already answered, or the run moved on.');
    }
    const fields = action.submitsForm === false ? [] : (pause.form?.fields ?? []);
    const { values, shown } = readForm(fields, answers, action.submitsForm === true);
    const lines = answerLines(shown);
    const { feedback, ...data } = values;
    await workflowRuntime.resume(ctx, gate.executionId, {
      nodePath: gate.nodePath,
      data: {
        action: action.abort ? 'abort' : action.key === 'retry' ? 'retry' : 'approve',
        actionKey: action.key,
        data,
        ...(feedback ? { feedback: String(feedback) } : {}),
      },
      ...(action.abort ? { abort: true } : {}),
    });
    const label = chosenLabel(pause, action) ?? (lines.length > 0 ? undefined : action.label);
    const message = [...(label ? [`**${label}**`] : []), ...lines].join('\n\n');
    await adapter.postMessage(thread, message, ctx.userId);
  }

  /** A new run from the step that failed, keeping what the steps before it produced. */
  async rerun(
    ctx: XyneCtx,
    adapter: ChatAdapter,
    thread: ChatThread,
    executionId: string
  ): Promise<void> {
    const failed = await persistence.findFailedStep(executionId);
    if (!failed) {
      throw new Error('This run has no failed step to start again from.');
    }
    const newId = await workflowRuntime.rerunFromStep(ctx, executionId, failed.stepName);
    const link = `[Open the run](${runUrl(ctx.workspaceId, newId)})`;
    await adapter.postMessage(thread, `Running again from **${failed.stepName}**. ${link}`);
  }

  private async readWorkflow(ctx: XyneCtx, id: string): Promise<ChatWorkflow | null> {
    try {
      const record = await workflowRuntime.getWorkflow(ctx, id);
      if (
        record.status !== WorkflowStatus.ACTIVE ||
        record.eventType !== BuiltinTriggerType.MANUAL ||
        !record.permittedActions.includes('workflow:run')
      ) {
        return null;
      }
      const { trigger, settings } = JSON.parse(record.config ?? '{}');
      const fields = triggerFields(trigger?.config?.inputSchema ?? {});
      if (settings?.runNaming?.mode === 'user') {
        fields.push({ type: 'text', name: '__runIdentifier', label: 'Run name', required: true });
      }
      const name = readNameFromMetadata(record.metadata) ?? id;
      return { id, name, summary: record.summary, fields };
    } catch (error) {
      logger.debug('[workflow-chat] workflow not available to this person', { id, error });
      return null;
    }
  }
}

export const workflowChatService = new WorkflowChatService();
