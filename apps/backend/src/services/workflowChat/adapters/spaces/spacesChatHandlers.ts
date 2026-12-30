import type { AppActionResponse } from '@xyne/shared';
import { z } from 'zod';
import { getAutomationsBotUserId } from '@/automations/steps/automations-bot';
import { deliverEphemeralMessage } from '@/apps/core/ephemeralDelivery';
import { repositories } from '@/database/repositories';
import { flowMessageContent } from '@/utils/contentUtils';
import { logger } from '@/utils/logger';
import type { XyneCtx } from '@/workflowsV2/types';
import { commandPlaceSchema } from '../../core/types';
import type { ChatThread, CommandPlace } from '../../core/types';
import { workflowChatService } from '../../core/workflowChatService';
import {
  ANSWER_ACTION,
  PICK_ACTION,
  RERUN_ACTION,
  START_ACTION,
  WORKFLOW_APP_ID,
  pickerCard,
  startCard,
} from './cards';
import { findRunThread } from './spacesChatAdapter';
import { commandFiles } from './spacesFiles';

const runSchema = z.object({ executionId: z.string() });
const cardSchema = runSchema.extend({ nodePath: z.string() });

interface WorkflowCardClick {
  actionId: string;
  values: Record<string, unknown>;
  cardData: unknown;
  frontendUrl: string;
}

export async function openWorkflowPicker(
  ctx: XyneCtx,
  place: CommandPlace
): Promise<void> {
  const workflows = await workflowChatService.listWorkflows(ctx);
  const delivered = await deliverEphemeralMessage({
    channelId: place.channelId,
    recipientId: ctx.userId,
    senderId: await getAutomationsBotUserId(ctx.workspaceId),
    messageDelivery: 'OPENSCREEN',
    appId: WORKFLOW_APP_ID,
    buildContent: async (capability) => {
      const data = { ...place, __xyneFlowToken: capability?.token };
      return flowMessageContent(pickerCard(workflows, data), WORKFLOW_APP_ID);
    },
  });
  if (!delivered.ok) {
    throw new Error(`Could not open the workflow picker: ${delivered.reason}`);
  }
}

export async function handleWorkflowClick(
  ctx: XyneCtx,
  click: WorkflowCardClick
): Promise<AppActionResponse> {
  const { actionId } = click;
  try {
    if (actionId.startsWith(ANSWER_ACTION)) {
      return await answer(ctx, click, actionId.slice(ANSWER_ACTION.length));
    }
    if (cardSchema.safeParse(click.cardData).success) {
      throw new Error("A workflow's own card can only answer its run.");
    }
    if (actionId.startsWith(PICK_ACTION)) {
      return await pick(ctx, click, actionId.slice(PICK_ACTION.length));
    }
    if (actionId.startsWith(START_ACTION)) {
      return await start(ctx, click, actionId.slice(START_ACTION.length));
    }
    if (actionId === RERUN_ACTION) {
      return await rerun(ctx, click);
    }
    throw new Error(`Unknown card action ${actionId}`);
  } catch (error) {
    logger.error('[workflow-chat] card action failed', { actionId, error });
    return { type: 'error', message: error instanceof Error ? error.message : String(error) };
  }
}

async function pick(
  ctx: XyneCtx,
  click: WorkflowCardClick,
  workflowId: string
): Promise<AppActionResponse> {
  const place = commandPlaceSchema.parse(click.cardData);
  const workflow = await workflowChatService.getWorkflow(ctx, workflowId);
  const files = await commandFiles(ctx, place, workflow.fields);
  return { type: 'next_screen', flowJSON: startCard(workflow, place, files) };
}

async function start(
  ctx: XyneCtx,
  click: WorkflowCardClick,
  workflowId: string
): Promise<AppActionResponse> {
  const { draftFileIds, ...from } = commandPlaceSchema.parse(click.cardData);
  const place = { ...from, frontendUrl: click.frontendUrl };
  await workflowChatService.start(ctx, place, workflowId, click.values);
  await repositories.messageAttachments.deleteDrafts(draftFileIds, ctx.userId);
  return { type: 'close_screen' };
}

async function answer(
  ctx: XyneCtx,
  click: WorkflowCardClick,
  actionKey: string
): Promise<AppActionResponse> {
  const card = cardSchema.parse(click.cardData);
  const thread = await requireRunThread(card.executionId);
  await workflowChatService.answer(ctx, thread, card, actionKey, click.values);
  return { type: 'ack' };
}

async function rerun(ctx: XyneCtx, click: WorkflowCardClick): Promise<AppActionResponse> {
  const { executionId } = runSchema.parse(click.cardData);
  const thread = await requireRunThread(executionId);
  await workflowChatService.rerun(ctx, thread, executionId);
  return { type: 'ack' };
}

async function requireRunThread(executionId: string): Promise<ChatThread> {
  const thread = await findRunThread(executionId);
  if (!thread) {
    throw new Error('This run has no thread to continue in.');
  }
  return thread;
}
