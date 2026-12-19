import { db } from '@/database/client';
import { UserResponsibility } from '@xyne/shared';
import { UnreadableString } from '@xyne/spec';
import { openForSocket } from '@/services/websocketService';
import { findFormEntityValues } from '@/database/repositories/formEntityValueRepository';

export type KanbanCountsSnapshot = {
  id: string;
  workspaceId: string;
  boardId: string | null;
  channelId: string | null;
  projectId: string | null;
  stageName: string | null;
  statusV2: string | null;
  priority: string | null;
  assignedTo: string | null;
  createdBy: string | null;
  userGroupId: string | null;
  ticketType: string | null;
  merchantId?: string | null;
  isStageOverdue: boolean;
  eta: number | null;
  createdAt: number;
  tags: string[];
  prReviewers: string[];
  qaAssigned: string[];
  roleAssignments: Array<{ roleId: string; userIds: string[] }>;
  formFieldValues: Record<string, unknown>;
};

const toMillis = (value: Date | null | undefined): number | null => value?.getTime() ?? null;

/** A value as the counts event carries it: text as it is stored, re-encrypted for each socket (handleTicketCountsEvent). */
const snapshotValue = (value: unknown): unknown => (value instanceof UnreadableString ? openForSocket(value) : value);

/** `snapshot` with the given fields' values replaced; an undefined value removes the field. */
export const withFormFieldValues = (
  snapshot: KanbanCountsSnapshot,
  values: ReadonlyMap<string, unknown>,
): KanbanCountsSnapshot => {
  const formFieldValues = { ...snapshot.formFieldValues };
  for (const [fieldId, value] of values) {
    if (value === undefined) delete formFieldValues[fieldId];
    else formFieldValues[fieldId] = snapshotValue(value);
  }
  return { ...snapshot, formFieldValues };
};

export const buildKanbanCountsSnapshot = async (
  ticketId: string,
): Promise<KanbanCountsSnapshot | null> => {
  const ticket = await db.ticket.findUnique({
    where: { id: ticketId },
    select: {
      id: true,
      workspaceId: true,
      boardId: true,
      channelId: true,
      projectId: true,
      stageName: true,
      statusV2: true,
      priority: true,
      assignedTo: true,
      createdBy: true,
      userGroupId: true,
      ticketType: true,
      merchantId: true,
      isStageOverdue: true,
      eta: true,
      createdAt: true,
    },
  }) as (KanbanCountsSnapshot & {
    assignedTo: string | null;
    createdBy: string | null;
    userGroupId: string | null;
    ticketType: string | null;
    merchantId: string | null;
    eta: Date | null;
    createdAt: Date;
    isStageOverdue?: boolean | null;
  }) | null;

  if (!ticket) return null;

  const [tags, assignments, formValues] = await Promise.all([
    db.ticketTag.findMany({
      where: { ticketId },
      select: { name: true },
    }),
    db.ticketAssignment.findMany({
      where: { ticketId },
      select: { userId: true, roleId: true, userResponsibility: true },
    }),
    findFormEntityValues(db, {
      where: {
        entityId: ticketId,
        entityType: 'TICKET',
      },
    }),
  ]);

  const prReviewers = assignments
    .filter(item => item.userResponsibility === UserResponsibility.PR_REVIEWER)
    .map(item => item.userId)
    .filter((id): id is string => Boolean(id));
  const qaAssigned = assignments
    .filter(item => item.userResponsibility === UserResponsibility.QA)
    .map(item => item.userId)
    .filter((id): id is string => Boolean(id));

  const roleAssignmentsMap = new Map<string, string[]>();
  for (const assignment of assignments) {
    if (!assignment.roleId || !assignment.userId) continue;
    const existing = roleAssignmentsMap.get(assignment.roleId);
    if (existing) {
      existing.push(assignment.userId);
    } else {
      roleAssignmentsMap.set(assignment.roleId, [assignment.userId]);
    }
  }
  const roleAssignments = Array.from(roleAssignmentsMap.entries()).map(([roleId, userIds]) => ({
    roleId,
    userIds,
  }));

  const formFieldValues: Record<string, unknown> = {};
  for (const value of formValues) {
    formFieldValues[value.fieldId] = snapshotValue(value.value);
  }

  return {
    id: ticket.id,
    workspaceId: ticket.workspaceId,
    boardId: ticket.boardId,
    channelId: ticket.channelId,
    projectId: ticket.projectId,
    stageName: ticket.stageName,
    statusV2: ticket.statusV2,
    priority: ticket.priority,
    assignedTo: ticket.assignedTo,
    createdBy: ticket.createdBy,
    userGroupId: ticket.userGroupId,
    ticketType: ticket.ticketType,
    merchantId: ticket.merchantId,
    isStageOverdue: Boolean(ticket.isStageOverdue),
    eta: toMillis(ticket.eta),
    createdAt: ticket.createdAt.getTime(),
    tags: tags.map(tag => tag.name),
    prReviewers,
    qaAssigned,
    roleAssignments,
    formFieldValues,
  };
};

