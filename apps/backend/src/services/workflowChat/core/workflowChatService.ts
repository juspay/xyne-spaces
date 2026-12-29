import { BuiltinTriggerType, WorkflowStatus } from '@xyne/workflow-sdk';
import type { WorkflowRecord } from '@xyne/workflow-sdk';
import { validateTriggerPayload } from '@xyne/workflow-sdk/common';
import type { Attachment } from '@xyne/workflow-sdk/common';
import { redisService } from '@/services/redisService';
import { mayUseAttachment } from '@/workflowsV2/attachmentAccess';
import { copyRunLinks, linkAttachments } from '@/workflowsV2/attachmentRecords';
import { persistence, workflowRuntime } from '@/workflowsV2/runtime';
import type { XyneCtx } from '@/workflowsV2/types';
import { readNameFromMetadata } from '@/workflowsV2/utils';
import { runUrl, spacesChatAdapter } from '../adapters/spaces/spacesChatAdapter';
import { chosenLabel, findQuestion, readForm, triggerFields } from './forms';
import type { ChatPlace, ChatThread, ChatWorkflow } from './types';

const openRunLink = (thread: ChatThread, executionId: string): string =>
  `[Open the run](${runUrl(thread, executionId)})`;

async function usableHandles(ctx: XyneCtx, files: readonly Attachment[]): Promise<string[]> {
  const handles = files.map((file) => file.handle);
  const usable = await Promise.all(
    handles.map((handle) => mayUseAttachment(handle, { kind: 'user', ctx }))
  );
  if (usable.includes(false)) {
    throw new Error('One of these files is not available to you.');
  }
  return handles;
}

const RERUN_CLAIM_SECONDS = 60;
const PAGE_SIZE = 100;

function toChatWorkflow(
  record: WorkflowRecord & { permittedActions?: readonly string[] }
): ChatWorkflow | null {
  if (
    record.status !== WorkflowStatus.ACTIVE ||
    record.eventType !== BuiltinTriggerType.MANUAL ||
    !record.permittedActions?.includes('workflow:run')
  ) {
    return null;
  }
  const { trigger, settings } = JSON.parse(record.config ?? '{}');
  const inputSchema = trigger?.config?.inputSchema ?? {};
  const fields = triggerFields(inputSchema);
  if (settings?.runNaming?.mode === 'user') {
    fields.push({ type: 'text', name: '__runIdentifier', label: 'Run name', required: true });
  }
  const name = readNameFromMetadata(record.metadata) ?? record.id;
  return { id: record.id, name, summary: record.summary, inputSchema, fields };
}

class WorkflowChatService {
  async listWorkflows(ctx: XyneCtx): Promise<ChatWorkflow[]> {
    const workflows: ChatWorkflow[] = [];
    let cursor: string | undefined;
    do {
      const page = await workflowRuntime.listWorkflows(ctx, {
        limit: PAGE_SIZE,
        ...(cursor ? { cursor } : {}),
      });
      workflows.push(...page.items.map(toChatWorkflow).filter((workflow) => workflow !== null));
      cursor = page.nextCursor;
    } while (cursor);
    return workflows;
  }

  async getWorkflow(ctx: XyneCtx, id: string): Promise<ChatWorkflow> {
    const workflow = toChatWorkflow(await workflowRuntime.getWorkflow(ctx, id));
    if (!workflow) {
      throw new Error('You cannot run this workflow.');
    }
    return workflow;
  }

  async start(
    ctx: XyneCtx,
    place: ChatPlace,
    workflowId: string,
    answers: Record<string, unknown>
  ): Promise<void> {
    const workflow = await this.getWorkflow(ctx, workflowId);
    const { values, shown, files } = readForm(workflow.fields, answers, true);
    const [refused] = validateTriggerPayload(workflow.inputSchema, values);
    if (refused) {
      throw new Error(refused.message);
    }
    const handles = await usableHandles(ctx, files);
    const title = [workflow.name, shown[0]?.value].filter(Boolean).join(' · ');
    const chat = await spacesChatAdapter.openThread(ctx, place, { title, fields: shown }, files);
    await linkAttachments(handles, { workflowId });
    const executionId = await workflowRuntime.triggerManual(ctx, workflowId, { ...values, chat });
    await linkAttachments(handles, { workflowId, executionId });
    const thread = { ...chat, workspaceId: ctx.workspaceId };
    await spacesChatAdapter.postAsBot(
      thread,
      `Started. Questions and approvals will come here. ${openRunLink(thread, executionId)}`
    );
  }

  async answer(
    ctx: XyneCtx,
    thread: ChatThread,
    card: { executionId: string; nodePath: string },
    actionKey: string,
    answers: Record<string, unknown>
  ): Promise<void> {
    await spacesChatAdapter.assertCanPost(ctx, thread);
    const steps = await persistence.getStepRows(card.executionId);
    const question = findQuestion(steps, card.nodePath, actionKey);
    if (!question) {
      throw new Error('This was already answered, or the run moved on.');
    }
    const { nodePath, pause, action } = question;
    const fields = action.submitsForm === false ? [] : (pause.form?.fields ?? []);
    const { values, shown, files } = readForm(fields, answers, !action.abort);
    const handles = await usableHandles(ctx, files);
    const run = await persistence.getExecution(card.executionId);
    if (run) {
      await linkAttachments(handles, { workflowId: run.workflowId, executionId: card.executionId });
    }
    const { feedback, ...data } = values;
    await workflowRuntime.resume(ctx, card.executionId, {
      nodePath,
      data: {
        action: action.abort ? 'abort' : action.key === 'retry' ? 'retry' : 'approve',
        actionKey: action.key,
        data,
        ...(feedback ? { feedback: String(feedback) } : {}),
      },
      ...(action.abort ? { abort: true } : {}),
    });
    const title = chosenLabel(pause, action) ?? (shown.length > 0 ? undefined : action.label);
    await spacesChatAdapter.postAsPerson(ctx, thread, { title, fields: shown }, files);
  }

  async rerun(ctx: XyneCtx, thread: ChatThread, executionId: string): Promise<void> {
    await spacesChatAdapter.assertCanPost(ctx, thread);
    const failed = await persistence.findFailedStep(executionId);
    if (!failed) {
      throw new Error('This run has no failed step to start again from.');
    }
    const history = await persistence.listAuditEntries(executionId);
    if (history.some(({ kind }) => kind === 'run_rerun')) {
      throw new Error('This run was already run again.');
    }
    const claim = `workflow-chat:rerun:${executionId}`;
    if (!(await redisService.set(claim, ctx.userId, RERUN_CLAIM_SECONDS, true))) {
      throw new Error('This run is already being run again.');
    }
    const newId = await workflowRuntime
      .rerunFromStep(ctx, executionId, failed.stepName)
      .catch(async (error: unknown) => {
        await redisService.del(claim);
        throw error;
      });
    await copyRunLinks(executionId, newId);
    await spacesChatAdapter.postAsBot(
      thread,
      `Running again from **${failed.stepName}**. ${openRunLink(thread, newId)}`
    );
  }
}

export const workflowChatService = new WorkflowChatService();
