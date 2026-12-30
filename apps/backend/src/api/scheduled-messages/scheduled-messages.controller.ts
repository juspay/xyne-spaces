import { ChannelRole } from '@xyne/shared';
import { api } from '@xyne/spec';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { buildCronPattern, type MonthlyMode } from '@/utils/cronUtils';
import { scheduledMessageService } from '@/services/scheduledMessageService';
import {
  deleteScheduledMessageById,
  findScheduledMessageById,
  listScheduledMessagesInChannels,
  updateScheduledMessageById,
} from '@/bypassAcl/workspace/api';
import { ContractError, controller } from '@/framework/api';

// ── Schedule validation / normalization ──────────────────────────────────────
// Normalizes the raw schedule fields into exactly what we persist. Weekly stores a
// day list in daysOfWeek (monthly columns null); monthly sets daysOfWeek = "-" plus
// a mode and a packed integer value (see cronUtils for the encoding).
const MONTHLY_DOW = '-';

interface NormalizedSchedule {
  daysOfWeek: string;
  monthlyMode: MonthlyMode | null;
  monthlyValue: number | null;
}

interface ScheduleInput {
  daysOfWeek?: string;
  monthlyMode?: string;
  monthlyValue?: number | string;
}

function normalizeSchedule(input: ScheduleInput): { error: string } | { data: NormalizedSchedule } {
  const { daysOfWeek } = input;

  // Weekly — daysOfWeek is a comma-separated list of 0-6.
  if (daysOfWeek !== MONTHLY_DOW) {
    if (!daysOfWeek || !/^[0-6](,[0-6])*$/.test(daysOfWeek)) {
      return { error: 'daysOfWeek must be a comma-separated list of 0-6, or "-" for monthly' };
    }
    return { data: { daysOfWeek, monthlyMode: null, monthlyValue: null } };
  }

  // Monthly — mode + a single packed integer.
  const mode = input.monthlyMode;
  const value = Number(input.monthlyValue);
  if (!Number.isInteger(value)) {
    return { error: 'monthlyValue must be an integer' };
  }

  if (mode === 'DAY_OF_MONTH') {
    if (value !== -1 && (value < 1 || value > 28)) {
      return { error: 'monthlyValue for DAY_OF_MONTH must be 1..28, or -1 for the last day' };
    }
    return { data: { daysOfWeek: MONTHLY_DOW, monthlyMode: mode, monthlyValue: value } };
  }

  if (mode === 'NTH_WEEKDAY') {
    const ordinal = Math.floor(value / 10);
    const weekday = value % 10;
    if (![1, 2, 3, 4, 5].includes(ordinal) || weekday < 0 || weekday > 6) {
      return {
        error:
          'monthlyValue for NTH_WEEKDAY must be ordinal*10+weekday (ordinal 1..4 or 5=last, weekday 0..6)',
      };
    }
    return { data: { daysOfWeek: MONTHLY_DOW, monthlyMode: mode, monthlyValue: value } };
  }

  return { error: 'monthlyMode must be DAY_OF_MONTH or NTH_WEEKDAY' };
}

function cronFromSchedule(scheduledTime: string, s: NormalizedSchedule): string {
  return buildCronPattern({
    scheduledTime,
    daysOfWeek: s.daysOfWeek,
    monthlyMode: s.monthlyMode ?? undefined,
    monthlyValue: s.monthlyValue ?? undefined,
  });
}

async function checkMutatePermission(
  channelId: string,
  creatorId: string,
  userId: string,
): Promise<{ status: number; error: string } | null> {
  const rows = await db.channelParticipant.findMany({
    where: { channelId, userId: { in: [userId, creatorId] } },
    select: { userId: true, role: true },
  });
  const callerParticipant = rows.find((r) => r.userId === userId);
  if (!callerParticipant) {
    return { status: 403, error: 'You must be a participant of this channel' };
  }

  const isOwner = creatorId === userId;
  const creatorParticipant = rows.find((r) => r.userId === creatorId);
  const creatorIsActiveAdmin = creatorParticipant?.role === ChannelRole.ADMIN;

  if (creatorIsActiveAdmin) {
    if (!isOwner) {
      return {
        status: 403,
        error: 'Only the creator may modify this message while they remain a channel admin',
      };
    }
  } else if (callerParticipant.role !== ChannelRole.ADMIN) {
    return { status: 403, error: 'Only a channel admin may modify this message' };
  }
  return null;
}

// ── List all scheduled messages ─────────────────────────────────────────────
export const listScheduledMessages = controller(api.scheduledMessages.list, async (input) => {
  const userId = input.user?.id;
  if (!userId) throw new ContractError(401, { error: 'Unauthorized' });
  try {
    const adminChannels = await db.channelParticipant.findMany({
      where: { userId, role: ChannelRole.ADMIN },
      select: { channelId: true },
    });
    const channelIds = adminChannels.map((p) => p.channelId);
    // A channel admin sees every scheduled message in the channels they administer.
    const messages = await listScheduledMessagesInChannels(channelIds);

    const creatorAdminRows = messages.length
      ? await db.channelParticipant.findMany({
          where: {
            role: ChannelRole.ADMIN,
            OR: messages.map((m) => ({ channelId: m.channelId, userId: m.createdBy })),
          },
          select: { channelId: true, userId: true },
        })
      : [];
    const creatorIsAdmin = new Set(creatorAdminRows.map((r) => `${r.channelId}:${r.userId}`));
    const scheduledMessages = messages.map((m) => ({
      ...m,
      canEdit: m.createdBy === userId || !creatorIsAdmin.has(`${m.channelId}:${m.createdBy}`),
    }));
    return { scheduledMessages };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[SCHEDULED-MESSAGE-CTRL] List failed:', error);
    throw new ContractError(500, { error: 'Failed to list scheduled messages' });
  }
});

// ── Create a scheduled message ──────────────────────────────────────────────
export const createScheduledMessage = controller(api.scheduledMessages.create, async (input, reply) => {
  const userId = input.user?.id;
  if (!userId) throw new ContractError(401, { error: 'Unauthorized' });

  const { channelId, title, messageContent, scheduledTime } = input.body;
  // title and messageContent are UnreadableStrings: checked on their facts (none = empty).
  const titleLength = input.derived?.fields.title?.rawLength ?? 0;
  const messageLength = input.derived?.fields.messageContent?.rawLength ?? 0;

  // Basic validation
  if (!channelId || !title || !titleLength || !messageContent || !messageLength || !scheduledTime) {
    throw new ContractError(400, { error: 'Missing required fields' });
  }
  if (!/^\d{2}:\d{2}$/.test(scheduledTime)) {
    throw new ContractError(400, { error: 'scheduledTime must be HH:mm format' });
  }
  if (titleLength > 100) {
    throw new ContractError(400, { error: 'Title must be at most 100 characters' });
  }
  if (messageLength > 4000) {
    throw new ContractError(400, { error: 'Message must be at most 4000 characters' });
  }

  // Validate & normalize the recurrence (WEEKLY days-of-week, or MONTHLY mode).
  const normalized = normalizeSchedule(input.body);
  if ('error' in normalized) {
    throw new ContractError(400, { error: normalized.error });
  }

  try {
    // Verify user is an ADMIN of the channel
    const participant = await db.channelParticipant.findUnique({
      where: { channelId_userId: { channelId, userId } },
    });
    if (!participant) {
      throw new ContractError(403, { error: 'You must be a participant of this channel' });
    }
    if (participant.role !== ChannelRole.ADMIN) {
      throw new ContractError(403, { error: 'Only channel admins can create scheduled messages' });
    }

    const message = await db.scheduledMessage.create({
      data: {
        title,
        messageContent,
        channelId,
        ...normalized.data,
        scheduledTime,
        isActive: true,
        createdBy: userId,
        workspaceId: input.user!.workspaceId!,
      },
    });

    // Schedule the Bull cron job
    const cron = cronFromSchedule(scheduledTime, normalized.data);
    await scheduledMessageService.syncJob(channelId, cron, message.id);

    logger.info(`[SCHEDULED-MESSAGE-CTRL] Created message ${message.id} by user ${userId}`);
    reply.status(201);
    return { scheduledMessage: message };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[SCHEDULED-MESSAGE-CTRL] Create failed:', error);
    throw new ContractError(500, { error: 'Failed to create scheduled message' });
  }
});

// ── Update a scheduled message ──────────────────────────────────────────────
export const updateScheduledMessage = controller(api.scheduledMessages.update, async (input) => {
  const userId = input.user?.id;
  if (!userId) throw new ContractError(401, { error: 'Unauthorized' });

  const { id } = input.params;
  const { title, messageContent, scheduledTime, isActive } = input.body;

  if (scheduledTime !== undefined && !/^\d{2}:\d{2}$/.test(scheduledTime)) {
    throw new ContractError(400, { error: 'scheduledTime must be HH:mm format' });
  }

  try {
    // Check the message exists — checkMutatePermission below decides who may change it.
    const existing = await findScheduledMessageById(id);
    if (!existing) {
      throw new ContractError(404, { error: 'Scheduled message not found' });
    }

    const denied = await checkMutatePermission(existing.channelId, existing.createdBy, userId);
    if (denied) throw new ContractError(denied.status, { error: denied.error });

    // Merge any incoming schedule fields over the existing row, then normalize so
    // the persisted columns stay internally consistent (also handles switching
    // frequency, e.g. WEEKLY → MONTHLY).
    const normalized = normalizeSchedule({
      daysOfWeek: input.body.daysOfWeek ?? existing.daysOfWeek,
      monthlyMode: input.body.monthlyMode ?? existing.monthlyMode ?? undefined,
      monthlyValue: input.body.monthlyValue ?? existing.monthlyValue ?? undefined,
    });
    if ('error' in normalized) {
      throw new ContractError(400, { error: normalized.error });
    }

    // Build partial update — always write the full normalized schedule so stale
    // columns from a previous frequency are cleared.
    const data: Record<string, unknown> = { ...normalized.data };
    if (title !== undefined) data.title = title;
    if (messageContent !== undefined) data.messageContent = messageContent;
    if (scheduledTime !== undefined) data.scheduledTime = scheduledTime;
    if (isActive !== undefined) data.isActive = isActive;

    // checkMutatePermission above authorised a channel admin to edit another user's message.
    const updated = await updateScheduledMessageById(id, data);

    // Re-sync Bull job
    const effectiveTime = scheduledTime ?? existing.scheduledTime;
    const effectiveActive = isActive ?? existing.isActive;
    const cron = cronFromSchedule(effectiveTime, normalized.data);

    if (effectiveActive) {
      await scheduledMessageService.syncJob(existing.channelId, cron, id);
    } else {
      await scheduledMessageService.removeJob(id);
    }

    logger.info(`[SCHEDULED-MESSAGE-CTRL] Updated message ${id} by user ${userId}`);
    return { scheduledMessage: updated };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[SCHEDULED-MESSAGE-CTRL] Update failed:', error);
    throw new ContractError(500, { error: 'Failed to update scheduled message' });
  }
});

// ── Delete a scheduled message ──────────────────────────────────────────────
export const deleteScheduledMessage = controller(api.scheduledMessages.delete, async (input) => {
  const userId = input.user?.id;
  if (!userId) throw new ContractError(401, { error: 'Unauthorized' });

  const { id } = input.params;

  try {
    // checkMutatePermission below decides who may delete it.
    const existing = await findScheduledMessageById(id);
    if (!existing) {
      throw new ContractError(404, { error: 'Scheduled message not found' });
    }

    const denied = await checkMutatePermission(existing.channelId, existing.createdBy, userId);
    if (denied) throw new ContractError(denied.status, { error: denied.error });

    // checkMutatePermission above authorised a channel admin to delete another user's message.
    await deleteScheduledMessageById(id);

    // Remove Bull job
    await scheduledMessageService.removeJob(id);

    logger.info(`[SCHEDULED-MESSAGE-CTRL] Deleted message ${id} by user ${userId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[SCHEDULED-MESSAGE-CTRL] Delete failed:', error);
    throw new ContractError(500, { error: 'Failed to delete scheduled message' });
  }
});
