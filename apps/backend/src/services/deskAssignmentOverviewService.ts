import {
  ASSIGNMENT_AVAILABILITY_AUDIT_FIELD,
  ASSIGNMENT_AVAILABILITY_LABELS,
  ActivityType,
  AuditEntityType,
  TicketStatusV2,
  isAssignmentOfflineUntil,
  type DeskAssignmentAgentState,
  type DeskAssignmentAwayPeriod,
  type DeskAssignmentGroup,
  type DeskAssignmentOverview,
} from '@xyne/shared';
import { DatabaseClient } from '@/database/client';
import { listChannelAutoAssignQueue, overLimitPriorityOf } from '@/services/assignmentDrainService';

const prisma = DatabaseClient.getInstance();
const ACTIVE_FIELD = 'isActiveForAssignment';
const OPEN_STATUSES = [TicketStatusV2.TODO, TicketStatusV2.STARTED];

type PauseKind = 'BREAK' | 'OFFLINE' | null;

export interface AvailabilityEvent {
  field: string;
  oldValue: string | null;
  newValue: string | null;
  at: number;
}

const kindOfLabel = (label: string | null): PauseKind =>
  label === ASSIGNMENT_AVAILABILITY_LABELS.BREAK ? 'BREAK' : label === ASSIGNMENT_AVAILABILITY_LABELS.OFFLINE ? 'OFFLINE' : null;

const MAX_AWAY_PERIODS = 200;
const KIND_ENTRY_LAG_MS = 5_000;

/**
 * The stretches one member spent away in [fromMs, toMs], oldest first, from the audit entries of
 * their assignment state row since fromMs, in time order. Entries after toMs only tell what the
 * state was before them. `current` is the state now: it stands when there are no entries at all.
 */
export function awayPeriods(
  events: AvailabilityEvent[],
  fromMs: number,
  toMs: number,
  current: { active: boolean; kind: PauseKind },
): DeskAssignmentAwayPeriod[] {
  const periods: DeskAssignmentAwayPeriod[] = [];
  const firstActive = events.find(event => event.field === ACTIVE_FIELD);
  const firstKind = events.find(event => event.field === ASSIGNMENT_AVAILABILITY_AUDIT_FIELD);
  let active = firstActive ? firstActive.oldValue === 'true' : current.active;
  let kind: PauseKind = firstKind ? kindOfLabel(firstKind.oldValue) : events.length === 0 ? current.kind : null;
  let since = fromMs;
  const close = (at: number, ongoing = false) => {
    if (!active && at > since) {
      periods.push({ kind: kind ?? 'OTHER', from: since, to: at, startedBeforeRange: since === fromMs, ongoing });
    }
    since = at;
  };

  for (const event of events) {
    if (event.at > toMs) break;
    if (event.field === ACTIVE_FIELD) {
      close(event.at);
      active = event.newValue === 'true';
      if (active) kind = null;
      continue;
    }
    const next = kindOfLabel(event.newValue);
    // The kind is written just after the flag flips: it names the stretch that flip began. A
    // stretch already running for longer was something else (switched off in the group), so it ends here.
    const namesThisStretch = next !== null && kind === null && event.at - since <= KIND_ENTRY_LAG_MS;
    if (!namesThisStretch) close(event.at);
    kind = next;
  }
  const endsNow = toMs >= Date.now() - 60_000;
  // A pause from before types were recorded that is still running: name it by the state now.
  if (!active && !kind && endsNow) kind = current.kind;
  close(toMs, endsNow);
  return periods;
}

const secondsOf = (periods: DeskAssignmentAwayPeriod[], kind: DeskAssignmentAwayPeriod['kind']): number =>
  Math.round(periods.filter(period => period.kind === kind).reduce((sum, period) => sum + period.to - period.from, 0) / 1000);

/** The groups that handle a desk: its default group, its routing rules and its open tickets' groups. */
export async function deskGroupIds(channelId: string, defaultUserGroupId: string | null): Promise<string[]> {
  const [routed, holding] = await Promise.all([
    prisma.classificationMapping.findMany({ where: { channelId }, select: { userGroupId: true }, distinct: ['userGroupId'] }),
    prisma.ticket.groupBy({
      by: ['userGroupId'],
      where: { channelId, isArchived: false, statusV2: { in: OPEN_STATUSES }, userGroupId: { not: null } },
    }),
  ]);
  return [
    ...new Set([defaultUserGroupId, ...routed.map(row => row.userGroupId), ...holding.map(row => row.userGroupId)]),
  ].filter((id): id is string => !!id);
}

/**
 * One desk's assignment picture: per group, the tickets waiting for an agent and each member's
 * state, open tickets, tickets received and time away in the range.
 */
export async function getDeskAssignmentOverview(params: {
  channelId: string;
  workspaceId: string;
  defaultUserGroupId: string | null;
  from: Date;
  to: Date;
}): Promise<DeskAssignmentOverview> {
  const { channelId, workspaceId, defaultUserGroupId, from } = params;
  const now = Date.now();
  const to = new Date(Math.min(params.to.getTime(), now));
  const openOnDeskWhere = { channelId, isArchived: false, statusV2: { in: OPEN_STATUSES } };
  const candidateIds = await deskGroupIds(channelId, defaultUserGroupId);
  const groups = await prisma.userGroup.findMany({
    where: { id: { in: candidateIds }, workspaceId },
    select: { id: true, name: true, maxWorkload: true, metadata: true },
    orderBy: { name: 'asc' },
  });
  const range = { from: from.toISOString(), to: to.toISOString() };
  if (groups.length === 0) return { range, groups: [] };
  const groupIds = groups.map(group => group.id);

  const [members, states] = await Promise.all([
    prisma.userGroupMapping.findMany({ where: { userGroupId: { in: groupIds } }, select: { userId: true, userGroupId: true } }),
    prisma.userAssignmentState.findMany({
      where: { userGroupId: { in: groupIds } },
      select: { id: true, userId: true, userGroupId: true, isActiveForAssignment: true },
    }),
  ]);
  const userIds = [...new Set(members.map(member => member.userId))];

  const [users, openOnDesk, openInGroup, assignments, auditLogs, queues] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, name: true, displayName: true, assignmentUnavailableUntil: true },
    }),
    prisma.ticket.groupBy({
      by: ['assignedTo'],
      where: { ...openOnDeskWhere, assignedTo: { in: userIds } },
      _count: { _all: true },
    }),
    prisma.ticket.groupBy({
      by: ['assignedTo', 'userGroupId'],
      where: { userGroupId: { in: groupIds }, isArchived: false, statusV2: { in: OPEN_STATUSES }, assignedTo: { in: userIds } },
      _count: { _all: true },
    }),
    prisma.ticketActivity.findMany({
      where: { channelId, activityType: ActivityType.ASSIGNED_TO, timestamp: { gte: from, lte: to } },
      select: { ticketId: true, value: true },
    }),
    prisma.auditLog.findMany({
      where: {
        workspaceId,
        entityType: AuditEntityType.USER_GROUP_ASSIGNMENT_CONFIG,
        entityId: { in: groupIds },
        // Up to now, not `to`: for a past day, the first later entry says what the state was.
        createdAt: { gte: from },
      },
      select: {
        changes: {
          where: { tableName: 'user_assignment_states', field: { in: [ACTIVE_FIELD, ASSIGNMENT_AVAILABILITY_AUDIT_FIELD] } },
          select: { recordId: true, field: true, oldValue: true, newValue: true, createdAt: true },
        },
      },
    }),
    Promise.all(groups.map(group => listChannelAutoAssignQueue(group.id, channelId))),
  ]);

  const userById = new Map(users.map(user => [user.id, user]));
  const openOnDeskByUser = new Map(openOnDesk.map(row => [row.assignedTo, row._count._all]));
  const openInGroupByKey = new Map(openInGroup.map(row => [`${row.userGroupId}|${row.assignedTo}`, row._count._all]));
  const stateByKey = new Map(states.map(state => [`${state.userGroupId}|${state.userId}`, state]));

  const assignedTickets = new Map<string, Set<string>>();
  for (const { ticketId, value } of assignments) {
    const assignee = (value as { newValue?: unknown } | null)?.newValue;
    if (typeof assignee !== 'string' || !assignee) continue;
    if (!assignedTickets.has(assignee)) assignedTickets.set(assignee, new Set());
    assignedTickets.get(assignee)!.add(ticketId);
  }

  const eventsByState = new Map<string, AvailabilityEvent[]>();
  for (const change of auditLogs.flatMap(log => log.changes)) {
    if (!eventsByState.has(change.recordId)) eventsByState.set(change.recordId, []);
    eventsByState.get(change.recordId)!.push({
      field: change.field,
      oldValue: change.oldValue,
      newValue: change.newValue,
      at: change.createdAt.getTime(),
    });
  }
  for (const events of eventsByState.values()) events.sort((a, b) => a.at - b.at);

  const result: DeskAssignmentGroup[] = groups.map((group, index) => {
    const agents = members
      .filter(member => member.userGroupId === group.id)
      .map(member => {
        const user = userById.get(member.userId);
        const assignmentState = stateByKey.get(`${group.id}|${member.userId}`);
        const until = user?.assignmentUnavailableUntil?.getTime() ?? null;
        const kind: PauseKind = until === null ? null : isAssignmentOfflineUntil(until) ? 'OFFLINE' : 'BREAK';
        // A member with no state row is inactive, as the assignment engine reads it.
        const active = assignmentState?.isActiveForAssignment === true;
        const state: DeskAssignmentAgentState = kind ?? (active ? 'ONLINE' : 'INACTIVE');
        const periods = awayPeriods(
          assignmentState ? (eventsByState.get(assignmentState.id) ?? []) : [],
          from.getTime(),
          to.getTime(),
          { active, kind },
        );
        return {
          userId: member.userId,
          name: user?.displayName || user?.name || null,
          state,
          breakUntil: kind === 'BREAK' ? until : null,
          openOnDesk: openOnDeskByUser.get(member.userId) ?? 0,
          openInGroup: openInGroupByKey.get(`${group.id}|${member.userId}`) ?? 0,
          assignedInRange: assignedTickets.get(member.userId)?.size ?? 0,
          breakSeconds: secondsOf(periods, 'BREAK'),
          offlineSeconds: secondsOf(periods, 'OFFLINE'),
          otherAwaySeconds: secondsOf(periods, 'OTHER'),
          awayPeriods: periods.slice(-MAX_AWAY_PERIODS),
        };
      })
      .sort((a, b) => b.assignedInRange - a.assignedInRange || (a.name ?? '').localeCompare(b.name ?? ''));
    return {
      userGroupId: group.id,
      name: group.name,
      maxWorkload: group.maxWorkload,
      overLimitPriority: overLimitPriorityOf(group),
      waiting: queues[index]!,
      agents,
    };
  });

  return { range, groups: result };
}
