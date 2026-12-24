import type { AppActionResponse } from '@xyne/shared';
import { z } from 'zod';
import { deliverEphemeralMessage, flowMessageContent } from '@/apps/core/ephemeralDelivery';
import { logger } from '@/utils/logger';
import type { XyneCtx } from '@/workflowsV2/types';
import { findRunThread } from '../../core/runObserver';
import { workflowChatService } from '../../core/workflowChatService';
import {
  ACTION_PREFIX,
  GATE_ACTION,
  PICK_ACTION,
  RERUN_ACTION,
  START_ACTION,
  pickerCard,
  startCard,
} from './cards';
import { spacesChatAdapter } from './spacesChatAdapter';

export const WORKFLOW_COMMAND = 'workflow';

const placeSchema = z.object({ installedAppId: z.string(), channelId: z.string() });
const gateSchema = z.object({ executionId: z.string(), nodePath: z.string() });

interface WorkflowCardClick {
  actionId: string;
  values: Record<string, unknown>;
  cardData: unknown;
}

export const isWorkflowChatAction = (actionId: string): boolean =>
  actionId.startsWith(ACTION_PREFIX);

export async function openWorkflowPicker(
  ctx: XyneCtx,
  channelId: string,
  app: { appId: string; installedAppId: string; appUserId: string }
): Promise<void> {
  const { appId, installedAppId, appUserId } = app;
  const workflows = await workflowChatService.listWorkflows(ctx, installedAppId);
  const delivered = await deliverEphemeralMessage({
    channelId,
    recipientId: ctx.userId,
    senderId: appUserId,
    messageDelivery: 'OPENSCREEN',
    appId,
    // The token ties a click on the card to this person and this app.
    buildContent: async (capability) => {
      const card = pickerCard(workflows, { installedAppId, channelId });
      const data = {
        ...(card.data ?? {}),
        ...(capability && { __xyneFlowToken: capability.token }),
      };
      return flowMessageContent({ ...card, data }, appId, card.screenId);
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
  try {
    if (click.actionId === RERUN_ACTION) {
      return await rerun(ctx, click);
    }
    return click.actionId.startsWith(GATE_ACTION)
      ? await answerGate(ctx, click)
      : await pickOrStart(ctx, click);
  } catch (error) {
    logger.error('[workflow-chat] card action failed', { actionId: click.actionId, error });
    return { type: 'error', message: error instanceof Error ? error.message : String(error) };
  }
}

async function pickOrStart(ctx: XyneCtx, click: WorkflowCardClick): Promise<AppActionResponse> {
  const place = placeSchema.parse(click.cardData);
  if (click.actionId.startsWith(PICK_ACTION)) {
    const workflowId = click.actionId.slice(PICK_ACTION.length);
    const workflow = await workflowChatService.getWorkflow(ctx, place.installedAppId, workflowId);
    return { type: 'next_screen', flowJSON: startCard(workflow, place) };
  }
  const workflowId = click.actionId.slice(START_ACTION.length);
  await workflowChatService.start(ctx, spacesChatAdapter, place, workflowId, click.values);
  return { type: 'close_screen' };
}

async function answerGate(ctx: XyneCtx, click: WorkflowCardClick): Promise<AppActionResponse> {
  const gate = gateSchema.parse(click.cardData);
  const found = await findRunThread(gate.executionId, [spacesChatAdapter]);
  if (!found) {
    throw new Error('This card cannot be answered.');
  }
  const actionKey = click.actionId.slice(GATE_ACTION.length);
  const { adapter, thread } = found;
  await workflowChatService.answer(ctx, adapter, thread, gate, actionKey, click.values);
  return { type: 'ack' };
}

async function rerun(ctx: XyneCtx, click: WorkflowCardClick): Promise<AppActionResponse> {
  const { executionId } = z.object({ executionId: z.string() }).parse(click.cardData);
  const found = await findRunThread(executionId, [spacesChatAdapter]);
  if (!found) {
    throw new Error('This run cannot be started again from here.');
  }
  await workflowChatService.rerun(ctx, found.adapter, found.thread, executionId);
  return { type: 'ack' };
}
