import { ActivityType, TicketStatusV2, type DeskAgentHours } from '@xyne/shared';
import { DatabaseClient } from '@/database/client';
import { deskGroupIds } from '@/services/deskAssignmentOverviewService';

const prisma = DatabaseClient.getInstance();
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const CLOSED_STATUSES: string[] = [TicketStatusV2.COMPLETED, TicketStatusV2.CANCELLED];
const AUTOMATION_KEY = '';

type StatusChange = { field?: string; newValue?: unknown; isAutomation?: unknown; source?: unknown } | null;

/**
 * Tickets resolved or closed on one desk in the 24 hours from `dayStartMs`, by agent and by hour
 * of that day, with each agent's total one day and seven days earlier. A ticket counts once a
 * day, for whoever first moved it to a resolved or closed stage or status that day.
 */
export async function getDeskAgentHours(params: {
  channelId: string;
  workspaceId: string;
  defaultUserGroupId: string | null;
  dayStartMs: number;
}): Promise<DeskAgentHours> {
  const { channelId, workspaceId, dayStartMs } = params;
  const dayStarts = [dayStartMs, dayStartMs - DAY_MS, dayStartMs - 7 * DAY_MS];

  const preference = await prisma.emailChannelPreference.findUnique({ where: { channelId }, select: { boardId: true } });
  const boardId =
    preference?.boardId ??
    (await prisma.ticket.findFirst({ where: { channelId }, orderBy: { createdAt: 'desc' }, select: { boardId: true } }))?.boardId;
  const closedStages = new Set(
    boardId
      ? (
          await prisma.stage.findMany({
            where: { boardId, defaultTicketStatusV2: { in: CLOSED_STATUSES } },
            select: { name: true },
          })
        ).map(stage => stage.name)
      : [],
  );
  // Older status changes were saved without `field`.
  const closes = (value: StatusChange): boolean =>
    value?.field === 'stageName'
      ? typeof value.newValue === 'string' && closedStages.has(value.newValue)
      : typeof value?.newValue === 'string' && CLOSED_STATUSES.includes(value.newValue);

  const changes = await prisma.ticketActivity.findMany({
    where: {
      channelId,
      activityType: ActivityType.STATUS,
      OR: dayStarts.map(start => ({ timestamp: { gte: new Date(start), lt: new Date(start + DAY_MS) } })),
    },
    select: { ticketId: true, updatedBy: true, timestamp: true, value: true },
    orderBy: { timestamp: 'asc' },
  });

  const rows = new Map<string, { hours: number[]; totals: [number, number, number] }>();
  const counted = dayStarts.map(() => new Set<string>());
  for (const change of changes) {
    const value = change.value as StatusChange;
    if (!closes(value)) continue;
    const at = change.timestamp.getTime();
    const dayIndex = dayStarts.findIndex(start => at >= start && at < start + DAY_MS);
    if (dayIndex < 0 || counted[dayIndex]!.has(change.ticketId)) continue;
    counted[dayIndex]!.add(change.ticketId);
    const byAutomation = value?.isAutomation === true || value?.isAutomation === 'true' || value?.source === 'AUTOMATION';
    const key = byAutomation ? AUTOMATION_KEY : change.updatedBy;
    if (!rows.has(key)) rows.set(key, { hours: new Array<number>(24).fill(0), totals: [0, 0, 0] });
    const row = rows.get(key)!;
    row.totals[dayIndex]++;
    if (dayIndex === 0) row.hours[Math.floor((at - dayStartMs) / HOUR_MS)]!++;
  }

  const userIds = [...rows.keys()].filter(key => key !== AUTOMATION_KEY);
  const groupIds = await deskGroupIds(channelId, params.defaultUserGroupId);
  const [users, memberships] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, displayName: true } }),
    prisma.userGroupMapping.findMany({
      where: { userId: { in: userIds }, userGroupId: { in: groupIds }, userGroup: { workspaceId } },
      select: { userId: true, userGroup: { select: { name: true } } },
    }),
  ]);
  const userById = new Map(users.map(user => [user.id, user]));
  const groupNames = new Map<string, string[]>();
  for (const { userId, userGroup } of memberships) {
    groupNames.set(userId, [...(groupNames.get(userId) ?? []), userGroup.name]);
  }

  const agents = [...rows.entries()]
    .map(([key, row]) => {
      const user = userById.get(key);
      return {
        userId: key === AUTOMATION_KEY ? null : key,
        name: key === AUTOMATION_KEY ? null : user?.displayName || user?.name || null,
        groupName: groupNames.get(key)?.sort().join(', ') ?? null,
        hours: row.hours,
        total: row.totals[0],
        previousDayTotal: row.totals[1],
        previousWeekTotal: row.totals[2],
      };
    })
    .sort((a, b) => b.total - a.total || (a.name ?? '').localeCompare(b.name ?? ''));

  return { dayStartMs, agents };
}
