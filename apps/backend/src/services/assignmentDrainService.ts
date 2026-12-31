import { Prisma } from '@prisma/client';
import { ActivityType, TicketPriority, TicketStatusV2 } from '@xyne/shared';
import type { BoardMetadata } from '@xyne/shared';
import { DatabaseClient } from '@/database/client';
import type { DbTx } from '@/database/db';
import { recordTicketTimelineEvent } from '@/services/ticketTimelineEventService';
import type { TicketPreviousValue } from '@/zero/side-effects/types';
import { logger } from '@/utils/logger';
import { AssignmentType, clearCapacityAlert, evaluateAssignmentRule, notifyGroupAtCapacity } from '@/utils/assignmentEngine';
import { countWeightedOpenLoad, syncUserWorkload, syncUserWorkloadAllBoards } from '@/utils/workloadUtils';
import { syncConversationTicketMdFromPrismaTicket } from '@/utils/ticketMd';
import { getAutomationsBotUserId } from '@/automations/steps/automations-bot';
import { redisService } from '@/services/redisService';
import { requestGroupDrain } from '@/queues/assignmentDrainQueue';
import { currentWorkspaceId } from '@/database/tenant/context';
import { processSideEffectJobsInWorkspace } from '@/bypassAcl/workspace/zero';
import {
  claimQueuedTicket,
  drainGroupInWorkspace,
  findGroupWorkspaceId,
  readTicketForQueue,
  rebuildAutoAssignQueueInEveryWorkspace,
} from '@/bypassAcl/assignmentDrainServices';
import { listWorkspaceIds } from '@/bypassAcl/tenantUtils';
import { acquireLeadership, releaseLock } from '@/utils/distributedLock';

const prisma = DatabaseClient.getInstance();
const TAG = '[ASSIGNMENT-DRAIN]';
const PAGE_SIZE = 50;
const LIST_SCAN_LIMIT = 2000;
const DEFAULT_MAX_CLAIMS = 200;
const DEFAULT_BUDGET_MS = 20_000;
const ENQUEUE_RETRY_EVERY_MS = 60_000;
const INLINE_DRAIN_BUDGET_MS = 3_000;
const INLINE_MAX_CLAIMS = 5;
const GROUPS_KEY = 'autoassign:group-workspaces';
const REBUILT_KEY = 'autoassign:rebuilt';
const REBUILD_LOCK_KEY = 'lock:autoassign:rebuild';
const REBUILD_LOCK_TTL_SECONDS = 300;
const REBUILD_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const DROP_CONTEXT_SCRIPT = "if redis.call('ZSCORE', KEYS[1], ARGV[1]) then return 0 end return redis.call('HDEL', KEYS[2], ARGV[1])";

export type AutoAssignSource =
  | 'AI classification'
  | 'Default channel group'
  | 'Auto-assign retry'
  | 'Group change'
  | 'Board change'
  | 'Ticket created'
  | 'Channels desk'
  | 'App desk'
  | 'Automation'
  | 'Demerge'
  | 'Reassignment'
  | 'Reopened'
  | 'Unarchived';

export interface QueueTicketParams {
  ticketId: string;
  userGroupId: string;
  source: AutoAssignSource;
  sourceChannelId?: string | null;
}

export interface AutoAssignContext {
  source: AutoAssignSource;
  sourceChannelId: string | null;
  enqueuedAt: number | null;
}

export interface DrainResult {
  claimed: Array<{ ticketId: string; userId: string }>;
  remaining: number;
}

export interface AutoAssignGroup {
  id: string;
  workspaceId: string;
  isActive: boolean;
  maxWorkload: number | null;
  metadata: Prisma.JsonValue;
}

export const WAITING_TICKET: Prisma.TicketWhereInput = {
  OR: [{ assignedTo: null }, { assignedTo: '' }],
  isArchived: false,
  statusV2: { in: [TicketStatusV2.TODO, TicketStatusV2.STARTED] },
};

const QUEUED_STATUSES: TicketStatusV2[] = [TicketStatusV2.TODO, TicketStatusV2.STARTED, TicketStatusV2.PAUSED];

const PRIORITY_BAND_MS = 1e13;
const PRIORITY_BANDS: Record<string, number> = {
  [TicketPriority.CRITICAL]: -3,
  [TicketPriority.HIGH]: -2,
  [TicketPriority.MEDIUM]: -1,
  [TicketPriority.LOW]: 0,
};

const queueScore = (ticket: { priority: string; createdAt: Date }) =>
  (PRIORITY_BANDS[ticket.priority] ?? 0) * PRIORITY_BAND_MS + ticket.createdAt.getTime();

const overflowCutoff = (group: AutoAssignGroup): number | null => {
  const level = (group.metadata as { capOverflowPriority?: string } | null)?.capOverflowPriority;
  if (group.maxWorkload === null || !level || !Object.prototype.hasOwnProperty.call(PRIORITY_BANDS, level)) return null;
  return (PRIORITY_BANDS[level] + 1) * PRIORITY_BAND_MS;
};

export const overflowsCap = (group: AutoAssignGroup, priority: string): boolean => {
  const cutoff = overflowCutoff(group);
  return cutoff !== null && (PRIORITY_BANDS[priority] ?? 0) * PRIORITY_BAND_MS < cutoff;
};

const queueKey = (userGroupId: string) => `autoassign:{${userGroupId}}:q`;
const contextKey = (userGroupId: string) => `autoassign:{${userGroupId}}:ctx`;

const failedEnqueues = new Map<string, QueueTicketParams>();
let retryTimer: NodeJS.Timeout | null = null;

export function readAutoAssignContext(value: unknown): AutoAssignContext {
  let context: { source?: AutoAssignSource; sourceChannelId?: string | null; enqueuedAt?: number | null } = {};
  try {
    context = typeof value === 'string' ? JSON.parse(value) : {};
  } catch {
    context = {};
  }
  return {
    source: context.source ?? 'Auto-assign retry',
    sourceChannelId: context.sourceChannelId ?? null,
    enqueuedAt: context.enqueuedAt ?? null,
  };
}

export function boardUsesRoleSlots(metadata: unknown): boolean {
  const boardMetadata = metadata as BoardMetadata | null | undefined;
  return (
    (Array.isArray(boardMetadata?.assignmentRoles) && boardMetadata!.assignmentRoles!.length > 0)
    || boardMetadata?.fullRoleAssignment === true
  );
}

async function writeQueueEntry(
  userGroupId: string,
  workspaceId: string,
  ticketId: string,
  score: number,
  context: string,
): Promise<void> {
  const client = redisService.getClient();
  const parsed = JSON.parse(context);
  const multi = client.multi();
  if (parsed.sourceChannelId) {
    const existing = readAutoAssignContext(await client.hget(contextKey(userGroupId), ticketId));
    multi.hset(contextKey(userGroupId), ticketId, JSON.stringify({ ...parsed, enqueuedAt: existing.enqueuedAt ?? parsed.enqueuedAt }));
  } else multi.hsetnx(contextKey(userGroupId), ticketId, context);
  const results = await multi.zadd(queueKey(userGroupId), score, ticketId).exec();
  const failed = results?.find(([error]) => error);
  if (failed) throw failed[0];
  await client.hset(GROUPS_KEY, userGroupId, workspaceId);
}

async function removeQueueEntry(userGroupId: string, ticketId: string): Promise<void> {
  const client = redisService.getClient();
  await client.zrem(queueKey(userGroupId), ticketId);
  await client.hdel(contextKey(userGroupId), ticketId);
}

/**
 * One workspace's part of rebuildAutoAssignQueues: puts its waiting tickets back in the Redis queues.
 * Runs inside the workspace's scope (bypassAcl/assignmentDrainServices.ts); returns how many it queued.
 */
export async function rebuildWorkspaceQueueInScope(workspaceId: string, since: Date, context: string): Promise<number> {
  const tickets = await prisma.ticket.findMany({
    where: { ...WAITING_TICKET, statusV2: { in: QUEUED_STATUSES }, userGroupId: { not: null }, createdAt: { gte: since } },
    select: { id: true, userGroupId: true, priority: true, createdAt: true, board: { select: { metadata: true } } },
  });
  const groupIds = new Set<string>();
  let queued = 0;
  for (const ticket of tickets) {
    if (boardUsesRoleSlots(ticket.board.metadata)) continue;
    await writeQueueEntry(ticket.userGroupId!, workspaceId, ticket.id, queueScore(ticket), context);
    groupIds.add(ticket.userGroupId!);
    queued++;
  }
  for (const groupId of groupIds) requestGroupDrain(groupId, workspaceId, 'queue rebuilt');
  return queued;
}

export async function rebuildAutoAssignQueues(): Promise<boolean> {
  const client = redisService.getClient();
  if (await client.exists(REBUILT_KEY)) return false;
  const lock = await acquireLeadership(REBUILD_LOCK_KEY, REBUILD_LOCK_TTL_SECONDS);
  if (!lock) return false;
  try {
    if (await client.exists(REBUILT_KEY)) return false;
    const since = new Date(Date.now() - REBUILD_WINDOW_MS);
    const context = JSON.stringify({ source: 'Auto-assign retry', sourceChannelId: null, enqueuedAt: null });
    const workspaceIds = await listWorkspaceIds();
    const counts = await rebuildAutoAssignQueueInEveryWorkspace(since, context);
    if (counts.length === workspaceIds.length) await client.set(REBUILT_KEY, String(Date.now()));
    logger.warn(
      `${TAG} Auto-assign queue keys were missing; rebuilt them from the database (${counts.reduce((sum, n) => sum + n, 0)} waiting tickets from the last 7 days, ${workspaceIds.length - counts.length} workspaces failed)`,
    );
    return true;
  } finally {
    await releaseLock(lock);
  }
}

export async function retryFailedAutoAssignEnqueues(): Promise<void> {
  const pending = [...failedEnqueues.values()];
  failedEnqueues.clear();
  for (const params of pending) {
    await queueTicketForAutoAssign(params);
  }
  if (failedEnqueues.size === 0 && retryTimer) {
    clearInterval(retryTimer);
    retryTimer = null;
  }
}

export async function queueTicketForAutoAssign(params: QueueTicketParams): Promise<string | null> {
  const { ticketId, userGroupId, source, sourceChannelId } = params;
  try {
    const ticket = await readTicketForQueue(ticketId);
    const workspaceId = ticket?.workspaceId ?? currentWorkspaceId();
    if (!workspaceId) throw new Error(`no workspace for ticket ${ticketId}`);
    await writeQueueEntry(
      userGroupId,
      workspaceId,
      ticketId,
      ticket ? queueScore(ticket) : Date.now(),
      JSON.stringify({ source, sourceChannelId: sourceChannelId ?? null, enqueuedAt: Date.now() }),
    );
    logger.info(`${TAG} Queued ticket ${ticketId} for group ${userGroupId} (${source})`);
    requestGroupDrain(userGroupId, workspaceId, `queued:${source}`);
    return workspaceId;
  } catch (error) {
    logger.error(`${TAG} Failed to queue ticket ${ticketId} for group ${userGroupId}; retrying in-process:`, error);
    failedEnqueues.set(`${userGroupId}:${ticketId}`, params);
    if (!retryTimer) {
      retryTimer = setInterval(() => {
        retryFailedAutoAssignEnqueues().catch(retryError =>
          logger.error(`${TAG} Retrying failed queue writes failed:`, retryError),
        );
      }, ENQUEUE_RETRY_EVERY_MS);
      retryTimer.unref();
    }
    return null;
  }
}

export async function queueTicketAndAssignNow(params: QueueTicketParams): Promise<string | null> {
  const workspaceId = await queueTicketForAutoAssign(params);
  try {
    if (workspaceId) await drainGroup(params.userGroupId, workspaceId, { maxClaims: INLINE_MAX_CLAIMS, budgetMs: INLINE_DRAIN_BUDGET_MS });
  } catch (error) {
    logger.error(`${TAG} Inline drain failed for group ${params.userGroupId}; ticket ${params.ticketId} stays queued`, error);
  }
  const ticket = await prisma.ticket
    .findUnique({ where: { id: params.ticketId }, select: { assignedTo: true } })
    .catch(error => {
      logger.error(`${TAG} Failed to read ticket ${params.ticketId} after the inline drain`, error);
      return null;
    });
  return ticket?.assignedTo || null;
}

export async function rescoreQueuedTicket(ticketId: string): Promise<void> {
  try {
    const ticket = await prisma.ticket.findUnique({
      where: { id: ticketId },
      select: { priority: true, createdAt: true, userGroupId: true, assignedTo: true, workspaceId: true },
    });
    if (!ticket?.userGroupId || ticket.assignedTo) return;
    const changed = await redisService.getClient().zadd(queueKey(ticket.userGroupId), 'XX', 'CH', queueScore(ticket), ticketId);
    if (Number(changed) > 0) requestGroupDrain(ticket.userGroupId, ticket.workspaceId, 'priority changed');
  } catch (error) {
    logger.error(`${TAG} Failed to re-sort ticket ${ticketId} in its queue:`, error);
  }
}

export async function clearAutoAssignQueue(ticketId: string, userGroupId: string | null | undefined): Promise<void> {
  if (!userGroupId) return;
  failedEnqueues.delete(`${userGroupId}:${ticketId}`);
  try {
    await removeQueueEntry(userGroupId, ticketId);
  } catch (error) {
    logger.error(`${TAG} Failed to clear ticket ${ticketId} from the queue of group ${userGroupId}:`, error);
  }
}

async function dropGroupQueue(userGroupId: string): Promise<void> {
  const client = redisService.getClient();
  await client.del(queueKey(userGroupId), contextKey(userGroupId));
  await client.hdel(GROUPS_KEY, userGroupId);
}

export async function listQueuedGroups(): Promise<Array<{ groupId: string; workspaceId: string }>> {
  const client = redisService.getClient();
  const groups = await client.hgetall(GROUPS_KEY);
  const queued: Array<{ groupId: string; workspaceId: string }> = [];
  for (const [groupId, workspaceId] of Object.entries(groups)) {
    if ((await client.zcard(queueKey(groupId))) > 0) {
      queued.push({ groupId, workspaceId });
      continue;
    }
    await client.hdel(GROUPS_KEY, groupId);
    if ((await client.zcard(queueKey(groupId))) > 0) {
      await client.hset(GROUPS_KEY, groupId, workspaceId);
      queued.push({ groupId, workspaceId });
    }
  }
  return queued;
}

export async function listAutoAssignQueue(
  userGroupId: string,
  limit = 50,
): Promise<{ total: number; items: Array<{ ticketId: string; queuedAt: number }> }> {
  const client = redisService.getClient();
  const [raw, size] = await Promise.all([
    client.zrange(queueKey(userGroupId), 0, LIST_SCAN_LIMIT - 1, 'WITHSCORES'),
    client.zcard(queueKey(userGroupId)),
  ]);
  const entries: string[] = [];
  for (let i = 0; i < raw.length; i += 2) entries.push(raw[i]);
  if (entries.length === 0) return { total: 0, items: [] };

  const waiting = await prisma.ticket.findMany({
    where: { ...WAITING_TICKET, id: { in: entries }, userGroupId },
    select: { id: true, createdAt: true },
  });
  const createdAtById = new Map(waiting.map(ticket => [ticket.id, ticket.createdAt.getTime()]));
  const visible = entries.filter(ticketId => createdAtById.has(ticketId));
  const items = visible.slice(0, limit);
  const contexts = items.length > 0
    ? await client.hmget(contextKey(userGroupId), ...items)
    : [];
  return {
    total: visible.length + Math.max(0, size - entries.length),
    items: items.map((ticketId, index) => ({
      ticketId,
      queuedAt: readAutoAssignContext(contexts[index]).enqueuedAt ?? createdAtById.get(ticketId)!,
    })),
  };
}

/** One desk's share of a group's queue, in queue order: highest priority first, then oldest. */
export async function listChannelAutoAssignQueue(
  userGroupId: string,
  channelId: string,
  limit = 50,
): Promise<{
  total: number;
  oldestQueuedAt: number | null;
  byPriority: Array<{ priority: string; count: number }>;
  items: Array<{ ticketId: string; priority: string; queuedAt: number }>;
}> {
  const client = redisService.getClient();
  const entries = await client.zrange(queueKey(userGroupId), 0, LIST_SCAN_LIMIT - 1);
  const empty = { total: 0, oldestQueuedAt: null, byPriority: [], items: [] };
  if (entries.length === 0) return empty;

  const waiting = await prisma.ticket.findMany({
    where: { ...WAITING_TICKET, id: { in: entries }, userGroupId, channelId },
    select: { id: true, createdAt: true, priority: true },
  });
  if (waiting.length === 0) return empty;
  const ticketById = new Map(waiting.map(ticket => [ticket.id, ticket]));
  const visible = entries.filter(ticketId => ticketById.has(ticketId));
  const contexts = await client.hmget(contextKey(userGroupId), ...visible);
  const queued = visible.map((ticketId, index) => {
    const ticket = ticketById.get(ticketId)!;
    return {
      ticketId,
      priority: ticket.priority,
      queuedAt: readAutoAssignContext(contexts[index]).enqueuedAt ?? ticket.createdAt.getTime(),
    };
  });

  const counts = new Map<string, number>();
  for (const { priority } of queued) counts.set(priority, (counts.get(priority) ?? 0) + 1);
  return {
    total: queued.length,
    oldestQueuedAt: Math.min(...queued.map(item => item.queuedAt)),
    byPriority: Object.keys(PRIORITY_BANDS)
      .filter(priority => counts.has(priority))
      .map(priority => ({ priority, count: counts.get(priority)! })),
    items: queued.slice(0, limit),
  };
}

/** The lowest priority a group assigns past its limit, or null when it has none. */
export const overLimitPriorityOf = (group: Pick<AutoAssignGroup, 'maxWorkload' | 'metadata'>): string | null => {
  const level = (group.metadata as { capOverflowPriority?: string } | null)?.capOverflowPriority;
  return group.maxWorkload !== null && level && Object.prototype.hasOwnProperty.call(PRIORITY_BANDS, level) ? level : null;
};

export function drainGroup(
  userGroupId: string,
  workspaceId: string,
  opts?: { maxClaims?: number; budgetMs?: number },
): Promise<DrainResult> {
  return drainGroupInWorkspace(userGroupId, workspaceId, opts ?? {});
}

export async function drainGroupInScope(
  userGroupId: string,
  opts: { maxClaims?: number; budgetMs?: number },
): Promise<DrainResult> {
  const group = await prisma.userGroup.findUnique({
    where: { id: userGroupId },
    select: { id: true, workspaceId: true, isActive: true, maxWorkload: true, metadata: true },
  });
  if (!group) {
    const realWorkspaceId = await findGroupWorkspaceId(userGroupId);
    if (realWorkspaceId) {
      await redisService.getClient().hset(GROUPS_KEY, userGroupId, realWorkspaceId);
      requestGroupDrain(userGroupId, realWorkspaceId, 'workspace corrected');
      logger.warn(`${TAG} Group ${userGroupId} is not in this workspace; draining it in ${realWorkspaceId}`);
      return { claimed: [], remaining: 0 };
    }
    await dropGroupQueue(userGroupId);
    logger.warn(`${TAG} Group ${userGroupId} not found; dropped its queue`);
    return { claimed: [], remaining: 0 };
  }
  const maxClaims = opts.maxClaims ?? DEFAULT_MAX_CLAIMS;
  const budgetMs = opts.budgetMs ?? DEFAULT_BUDGET_MS;
  const startedAt = Date.now();
  const client = redisService.getClient();
  const key = queueKey(group.id);
  const claimed: DrainResult['claimed'] = [];
  const cutoff = overflowCutoff(group);
  let overflowOnly = false;

  if (!group.isActive) {
    const remaining = await client.zcard(key);
    logger.info(`${TAG} Group ${group.id} is inactive; ${remaining} queued ticket(s) wait for it to be reactivated`);
    return { claimed, remaining };
  }

  if (group.maxWorkload !== null) {
    const maxWorkload = group.maxWorkload;
    const head = await client.zrange(key, 0, LIST_SCAN_LIMIT - 1);
    if (head.length === 0) {
      await clearCapacityAlert(group.id);
      return { claimed, remaining: 0 };
    }
    const [activeStates, headProjects] = await Promise.all([
      prisma.userAssignmentState.findMany({
        where: { userGroupId: group.id, isActiveForAssignment: true },
        select: { userId: true },
      }),
      prisma.ticket.groupBy({ by: ['projectId'], where: { ...WAITING_TICKET, id: { in: head }, userGroupId: group.id } }),
    ]);
    const memberIds = activeStates.map(state => state.userId);
    let hasRoom = headProjects.length === 0;
    for (const { projectId } of headProjects) {
      const loads = await countWeightedOpenLoad(prisma, group.id, projectId, memberIds);
      if (memberIds.some(userId => (loads.get(userId) ?? 0) < maxWorkload)) {
        hasRoom = true;
        break;
      }
    }
    if (!hasRoom) {
      if (cutoff !== null) {
        const urgent = await prisma.ticket.findMany({
          where: {
            ...WAITING_TICKET,
            userGroupId: group.id,
            priority: { in: Object.keys(PRIORITY_BANDS).filter(priority => overflowsCap(group, priority)) },
          },
          select: { id: true, priority: true, createdAt: true },
          take: LIST_SCAN_LIMIT,
        });
        if (urgent.length > 0) {
          const multi = client.multi();
          for (const ticket of urgent) multi.zadd(key, 'XX', queueScore(ticket), ticket.id);
          await multi.exec();
        }
        overflowOnly = (await client.zcount(key, '-inf', `(${cutoff}`)) > 0;
      }
      if (memberIds.length > 0 && (!overflowOnly || (await client.zcount(key, cutoff!, '+inf')) > 0)) {
        notifyGroupAtCapacity(group.id).catch(error =>
          logger.error(`${TAG} Failed to send the capacity alert for group ${group.id}:`, error),
        );
      }
      if (!overflowOnly) {
        const remaining = await client.zcard(key);
        logger.info(
          `${TAG} Group ${group.id}: no active member below maxWorkload ${maxWorkload}; ${remaining} ticket(s) keep waiting`,
        );
        return { claimed, remaining };
      }
    }
  }

  const actorId = await getAutomationsBotUserId(group.workspaceId);
  const skippedPools = new Set<string>();
  const roleSlotBoards = new Map<string, boolean>();
  const usesRoleSlots = async (boardId: string): Promise<boolean> => {
    if (!roleSlotBoards.has(boardId)) {
      const board = await prisma.board.findUnique({ where: { id: boardId }, select: { metadata: true } });
      roleSlotBoards.set(boardId, boardUsesRoleSlots(board?.metadata));
    }
    return roleSlotBoards.get(boardId)!;
  };
  const readTicket = (ticketId: string) =>
    prisma.ticket.findUnique({
      where: { id: ticketId },
      select: { id: true, boardId: true, projectId: true, channelId: true, userGroupId: true, assignedTo: true, statusV2: true, isArchived: true, priority: true, createdAt: true },
    });
  const isDropped = async (ticket: Awaited<ReturnType<typeof readTicket>>): Promise<boolean> =>
    !ticket
    || !!ticket.assignedTo
    || ticket.isArchived
    || !(QUEUED_STATUSES as string[]).includes(ticket.statusV2)
    || !ticket.userGroupId
    || (await usesRoleSlots(ticket.boardId));

  let offset = 0;
  let stoppedEarly = false;
  let rescored = false;
  let overCapacity = false;
  let hasMorePages = true;

  while (hasMorePages && !stoppedEarly) {
    const raw = overflowOnly
      ? await client.zrangebyscore(key, '-inf', `(${cutoff}`, 'WITHSCORES', 'LIMIT', offset, PAGE_SIZE)
      : await client.zrange(key, offset, offset + PAGE_SIZE - 1, 'WITHSCORES');
    const page: Array<{ ticketId: string; score: number }> = [];
    for (let i = 0; i < raw.length; i += 2) page.push({ ticketId: raw[i], score: Number(raw[i + 1]) });
    const contexts = page.length > 0
      ? await client.hmget(contextKey(group.id), ...page.map(entry => entry.ticketId))
      : [];
    let kept = 0;

    for (const [index, { ticketId, score }] of page.entries()) {
      if (claimed.length >= maxClaims || Date.now() - startedAt >= budgetMs) {
        stoppedEarly = true;
        break;
      }
      kept++;
      const context = readAutoAssignContext(contexts[index]);

      try {
        let ticket = await readTicket(ticketId);
        if (await isDropped(ticket)) {
          await client.zrem(key, ticketId);
          ticket = await readTicket(ticketId);
          if (await isDropped(ticket)) {
            await client.eval(DROP_CONTEXT_SCRIPT, 2, key, contextKey(group.id), ticketId);
            kept--;
            logger.info(`${TAG} Ticket ${ticketId} no longer waits in group ${group.id}; dropped from the queue`);
          } else if (ticket!.userGroupId === group.id) {
            await client.zadd(key, queueScore(ticket!), ticketId);
          } else {
            await writeQueueEntry(ticket!.userGroupId!, group.workspaceId, ticketId, queueScore(ticket!), JSON.stringify(context));
            await removeQueueEntry(group.id, ticketId);
            kept--;
            requestGroupDrain(ticket!.userGroupId, group.workspaceId, 'queue moved');
            logger.info(`${TAG} Ticket ${ticketId} moved from group ${group.id} to ${ticket!.userGroupId}; queue entry moved`);
          }
          continue;
        }
        if (!ticket) continue;
        if (ticket.statusV2 === TicketStatusV2.PAUSED) continue;
        if (ticket.userGroupId !== group.id) {
          await writeQueueEntry(ticket.userGroupId!, group.workspaceId, ticketId, queueScore(ticket), JSON.stringify(context));
          await removeQueueEntry(group.id, ticketId);
          kept--;
          requestGroupDrain(ticket.userGroupId, group.workspaceId, 'queue moved');
          logger.info(`${TAG} Ticket ${ticketId} moved from group ${group.id} to ${ticket.userGroupId}; queue entry moved`);
          continue;
        }

        if (queueScore(ticket) !== score) {
          await client.zadd(key, 'XX', queueScore(ticket), ticketId);
          rescored = true;
          continue;
        }

        const overflow = overflowsCap(group, ticket.priority);
        const pool = `${ticket.boardId}|${ticket.channelId}|${context.sourceChannelId ?? ''}|${overflow}`;
        if (skippedPools.has(pool)) continue;

        const evaluate = (ignoreMaxWorkload: boolean) =>
          evaluateAssignmentRule(
            group.id,
            ticket!.boardId,
            AssignmentType.TICKET_ASSIGNEE,
            undefined,
            ticket!.projectId,
            ticket!.channelId,
            context.sourceChannelId ?? undefined,
            ignoreMaxWorkload,
          );
        let result = await evaluate(overflowOnly);
        if (overflow && !overflowOnly && !result.assignedUserId && result.reason === 'AT_CAPACITY') {
          result = await evaluate(true);
        }
        const claim = result.assignedUserId
          ? await claimQueuedTicket(ticketId, group, actorId, context, context.enqueuedAt ?? ticket.createdAt.getTime(), result.assignedUserId)
          : { outcome: 'no-candidate' as const, reason: result.reason };
        if (claim.outcome === 'gone') continue;
        if (claim.outcome === 'no-candidate') {
          skippedPools.add(pool);
          logger.info(`${TAG} No assignee for ticket ${ticketId} in group ${group.id} (${claim.reason ?? 'unknown'}); its pool waits`);
          continue;
        }
        if (claim.outcome === 'at-max-tickets') {
          overCapacity = true;
          logger.info(`${TAG} Picked ${claim.userId} for ticket ${ticketId} but they are over their maxTickets on board ${ticket.boardId}; trying the next ticket`);
          continue;
        }
        if (claim.outcome === 'over-capacity') {
          skippedPools.add(pool);
          overCapacity = true;
          logger.info(`${TAG} Picked ${claim.userId} for ticket ${ticketId} but their live load is at maxWorkload; its pool waits`);
          await syncUserWorkloadAllBoards(claim.userId, group.id, actorId).catch(error =>
            logger.error(`${TAG} Workload sync failed for user ${claim.userId}:`, error),
          );
          continue;
        }

        kept--;
        claimed.push({ ticketId, userId: claim.userId });
        logger.info(`${TAG} Assigned ticket ${ticketId} to ${claim.userId} after ${claim.waitedMs}ms in the queue (group ${group.id})`);
        await removeQueueEntry(group.id, ticketId).catch(error =>
          logger.error(`${TAG} Failed to remove claimed ticket ${ticketId} from the queue:`, error),
        );
        await syncUserWorkload(claim.userId, group.id, ticket.boardId, actorId).catch(error =>
          logger.error(`${TAG} Workload sync failed for user ${claim.userId}:`, error),
        );

        await processSideEffectJobsInWorkspace(
          { userId: actorId, workspaceId: group.workspaceId },
          [
            {
              entityType: 'tickets',
              entityId: ticketId,
              operation: 'update',
              args: { id: ticketId, assignedTo: claim.userId },
              previousValue: claim.previousValue,
            },
          ],
          { userID: actorId, workspaceId: group.workspaceId, role: '', orgRole: '', memberId: '' },
        );

        const assigned = await prisma.ticket.findUnique({ where: { id: ticketId } });
        if (!assigned) continue;
        await syncConversationTicketMdFromPrismaTicket(prisma, assigned).catch(error =>
          logger.warn(`${TAG} ticketMd sync failed for ticket ${ticketId}:`, error),
        );
      } catch (error) {
        if (String((error as { message?: unknown })?.message ?? '').includes('lock timeout')) {
          logger.warn(`${TAG} Group ${group.id} is being drained elsewhere; handing over`);
          stoppedEarly = true;
          break;
        }
        logger.error(`${TAG} Failed to drain ticket ${ticketId} in group ${group.id}; skipping it`, error);
      }
    }

    offset += kept;
    hasMorePages = page.length === PAGE_SIZE;
  }

  const remaining = await client.zcard(key);
  if (remaining === 0) {
    await clearCapacityAlert(group.id);
  } else if (stoppedEarly || rescored || (overCapacity && claimed.length > 0)) {
    requestGroupDrain(group.id, group.workspaceId, 'drain:continue');
  }
  logger.info(`${TAG} Group ${group.id}: assigned ${claimed.length}, ${remaining} still waiting${stoppedEarly ? ', continuing' : ''}`);
  return { claimed, remaining };
}

export type QueuedTicketClaim =
  | { outcome: 'claimed'; userId: string; waitedMs: number; previousValue: TicketPreviousValue }
  | { outcome: 'gone' }
  | { outcome: 'no-candidate'; reason?: string }
  | { outcome: 'over-capacity'; userId: string }
  | { outcome: 'at-max-tickets'; userId: string };

export async function claimLockedTicket(
  tx: DbTx,
  ticketId: string,
  group: AutoAssignGroup,
  actorId: string,
  context: AutoAssignContext,
  queuedAt: number,
  userId: string,
): Promise<QueuedTicketClaim> {

  const ticket = await tx.ticket.findFirst({
    where: { ...WAITING_TICKET, id: ticketId, userGroupId: group.id },
    select: {
      id: true,
      workspaceId: true,
      boardId: true,
      projectId: true,
      channelId: true,
      conversationId: true,
      assignedTo: true,
      stageName: true,
      statusV2: true,
      priority: true,
      eta: true,
      userGroupId: true,
      createdBy: true,
      metadata: true,
    },
  });
  if (!ticket) return { outcome: 'gone' };

  let overLimit = false;
  if (group.maxWorkload !== null) {
    const loads = await countWeightedOpenLoad(tx, group.id, ticket.projectId, [userId]);
    if ((loads.get(userId) ?? 0) >= group.maxWorkload) {
      if (!overflowsCap(group, ticket.priority)) return { outcome: 'over-capacity', userId };
      overLimit = true;
    }
  }

  const expertise = await tx.userExpertiseMapping.findFirst({
    where: { userGroupId: group.id, boardId: ticket.boardId, userId },
    select: { maxTickets: true },
  });
  if (expertise && expertise.maxTickets >= 0) {
    const open = await tx.ticket.count({
      where: {
        assignedTo: userId,
        userGroupId: group.id,
        boardId: ticket.boardId,
        isArchived: false,
        statusV2: { in: [TicketStatusV2.TODO, TicketStatusV2.STARTED] },
      },
    });
    if (open > expertise.maxTickets) return { outcome: 'at-max-tickets', userId };
  }

  const now = new Date();
  const { count } = await tx.ticket.updateMany({
    where: { ...WAITING_TICKET, id: ticketId, userGroupId: group.id, priority: ticket.priority },
    data: { assignedTo: userId, updatedAt: now },
  });
  if (count === 0) return { outcome: 'gone' };

  const waitedMs = Math.max(0, now.getTime() - queuedAt);
  const [actor, assignee] = await Promise.all([
    tx.user.findUnique({ where: { id: actorId }, select: { name: true, displayName: true } }),
    tx.user.findUnique({ where: { id: userId }, select: { name: true, displayName: true } }),
  ]);
  await recordTicketTimelineEvent(
    {
      activity: {
        ticketId,
        workspaceId: ticket.workspaceId,
        channelId: ticket.channelId,
        updatedBy: actorId,
        activityType: ActivityType.ASSIGNED_TO,
        value: {
          field: 'assignedTo',
          oldValue: null,
          newValue: userId,
          reason: context.source,
          autoAssigned: true,
          waitedMs,
          ...(overLimit && { overLimit: true }),
        },
        timestamp: now,
      },
      message: ticket.conversationId
        ? {
            conversationId: ticket.conversationId,
            senderId: actorId,
            content: `${actor?.displayName || actor?.name || 'Auto-assign'} assigned to ${assignee?.displayName || assignee?.name || 'someone'}`,
            activityType: ActivityType.ASSIGNED_TO,
            workspaceId: ticket.workspaceId,
            createdAt: now,
          }
        : undefined,
    },
    tx,
  );
  await tx.subTicket.updateMany({ where: { mappedTicketId: ticketId }, data: { assignedTo: userId } });

  return {
    outcome: 'claimed',
    userId,
    waitedMs,
    previousValue: {
      assignedTo: ticket.assignedTo,
      stageName: ticket.stageName,
      statusV2: ticket.statusV2,
      priority: ticket.priority,
      title: null,
      description: null,
      eta: ticket.eta?.getTime() ?? null,
      boardId: ticket.boardId,
      userGroupId: ticket.userGroupId,
      createdBy: ticket.createdBy,
      channelId: ticket.channelId,
      metadata: ticket.metadata,
    },
  };
}
