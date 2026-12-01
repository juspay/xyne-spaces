import type { Prisma, PrismaClient } from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';
import { ActivityType, MessageType, dependencyPolicy, toEdges } from '@xyne/shared';
import { db } from '@/database/client';
import { ACLFactory } from '@/database/acl';
import { transaction } from '../base';
import { tryAdvisoryXactLock } from '../lockServices';
import { assertNoDependencyCycle } from '../dependencyGraph';
import { settleOutgoingEdges } from './dependencySettle';
import { touchTickets } from './dependencyTouch';
import {
  canReadTicket, TICKET_SCOPE_SELECT, withWorkspaceRole, type SubTicketLinkActor,
} from '@/services/subTicketLinkService';
import {
  DependencyError, type CreateBlocksInput, type DependencySettings,
} from '@/services/dependencies/types';

export type DependencyActor = SubTicketLinkActor;
type Tx = Prisma.TransactionClient;
type TicketScope = Prisma.TicketGetPayload<{ select: typeof TICKET_SCOPE_SELECT }>;

export async function canEditDependencyTicket(tx: Tx, actor: DependencyActor, ticket: TicketScope) {
  if (!(await canReadTicket(tx, actor, ticket))) return false;
  const channel = await tx.channel.findFirst({
    where: { id: ticket.channelId, workspaceId: actor.workspaceId, isArchived: false },
    select: { id: true },
  });
  if (!channel) return false;
  // Resource WRITE is separate from the ticket's channel membership/read ACL.
  const resource = await tx.resource.findFirst({ where: { name: 'TICKETS' }, select: { id: true } });
  if (!resource) return false;
  const access = await tx.resourceAccess.findFirst({
    where: {
      workspaceId: actor.workspaceId, resourceId: resource.id, accessType: { in: ['WRITE', 'ADMIN'] },
      OR: [
        { userId: actor.userId },
        { userGroup: { workspaceId: actor.workspaceId, isActive: true, userGroupMappings: { some: { userId: actor.userId, workspaceId: actor.workspaceId } } } },
      ],
    },
    select: { id: true },
  });
  if (!access) return false;
  const acl = ACLFactory.getACL('ticket', {
    userId: actor.userId, workspaceId: actor.workspaceId, role: actor.role,
  }, tx as unknown as PrismaClient);
  const where = await acl.getMutateWhere() as Prisma.TicketWhereInput | null;
  return where != null && (await tx.ticket.count({ where: { AND: [{ id: ticket.id }, where] } })) > 0;
}

async function endpoints(tx: Tx, actor: DependencyActor, blockerId: string, dependentId: string) {
  const [blocker, dependent] = await Promise.all([blockerId, dependentId].map(id =>
    tx.ticket.findUnique({ where: { id }, select: TICKET_SCOPE_SELECT }),
  ));
  // Identical errors for missing, cross-workspace and unreadable tickets.
  if (!blocker || !dependent || !(await canReadTicket(tx, actor, blocker)) || !(await canReadTicket(tx, actor, dependent))) {
    throw new DependencyError('DEPENDENCY_NOT_FOUND', 'Dependency not found', 404);
  }
  if (!(await canEditDependencyTicket(tx, actor, blocker)) && !(await canEditDependencyTicket(tx, actor, dependent))) {
    throw new DependencyError('DEPENDENCY_FORBIDDEN', 'You must be able to edit one of these tickets', 403);
  }
  return { blocker, dependent };
}

const isWorkspaceAdmin = (role: string): boolean => role === 'OWNER' || role === 'ADMIN';

/**
 * A hard gate only means something if not everyone can lift it. Changing, removing or
 * satisfying a hard dependency needs a workspace admin, unless the blocker is already cancelled
 * or archived (`reviewNeededAt`), where nobody could ever satisfy it and the dependent would
 * be stuck for good.
 */
async function assertCanRelaxHard(
  tx: Tx,
  actor: DependencyActor,
  dependentBoardId: string,
  row: { strength?: string | null; gatedStageId?: string | null; reviewNeededAt?: Date | null },
): Promise<void> {
  if (isWorkspaceAdmin(actor.role) || row.reviewNeededAt != null) {
    return;
  }
  const board = await tx.board.findFirst({
    where: { id: dependentBoardId, workspaceId: actor.workspaceId },
    select: { metadata: true },
  });
  const policy = dependencyPolicy(board?.metadata);
  const hard =
    row.strength === 'HARD' ||
    policy.defaultStrength === 'HARD' ||
    (row.gatedStageId != null && policy.hardGateStageIds.includes(row.gatedStageId));
  if (hard) {
    throw new DependencyError(
      'DEPENDENCY_HARD_ADMIN_ONLY',
      'Only a workspace admin can change, remove or satisfy a hard dependency',
      403,
    );
  }
}

async function validateSettings(tx: Tx, blocker: TicketScope, dependent: TicketScope, settings: DependencySettings) {
  if (blocker.id === dependent.id) throw new DependencyError('DEPENDENCY_SELF', 'A ticket cannot block itself', 400);
  const board = await tx.board.findFirst({ where: { id: dependent.boardId, workspaceId: dependent.workspaceId } });
  if (!board || board.boardType === 'FLOW') throw new DependencyError('DEPENDENCY_FLOW', 'FLOW stages are managed by the flow engine', 400);
  for (const [id, boardId] of [[settings.gatedStageId, dependent.boardId], [settings.satisfiedStageId, blocker.boardId]] as const) {
    if (id && !(await tx.stage.findFirst({ where: { id, boardId, workspaceId: dependent.workspaceId }, select: { id: true } }))) {
      throw new DependencyError('DEPENDENCY_STAGE', 'Choose a stage on the correct board', 400);
    }
  }
}

/** Generic text is intentional: thread viewers may not share the actor's access to the other endpoint. */
export async function recordDependencyChange(
  tx: Tx,
  actor: DependencyActor,
  tickets: readonly TicketScope[],
  action: string,
  options: {
    /** Extra activity fields for one ticket only, e.g. a free-text reason for the dependent. */
    extra?: (ticket: TicketScope) => Record<string, unknown>;
    /** Thread message text. Defaults to "Ticket dependency <action>". */
    message?: string;
  } = {},
) {
  const now = new Date();
  await touchTickets(tx, tickets.map((ticket) => ticket.id));
  for (const ticket of tickets) {
    await tx.ticketActivity.create({ data: {
      id: uuidv4(), workspaceId: actor.workspaceId, ticketId: ticket.id,
      updatedBy: actor.userId, timestamp: now, activityType: ActivityType.REFERENCE_TICKET,
      channelId: ticket.channelId, value: { relationType: 'BLOCKS', action, ...(options.extra?.(ticket) ?? {}) },
    } });
    await tx.message.create({ data: {
      messageId: uuidv4(), workspaceId: actor.workspaceId,
      conversationId: ticket.conversationId, senderId: actor.userId,
      content: options.message ?? `Ticket dependency ${action}`, msgType: MessageType.SYSTEM,
      hasAttachment: false, edited: false, isDeleted: false, isSent: true,
      showInChannel: false, createdAt: now,
      metadata: { activityType: ActivityType.REFERENCE_TICKET, isTicketActivity: true },
    } });
  }
}

async function withDependencyWrite<T>(requestActor: DependencyActor, fn: (tx: Tx, actor: DependencyActor) => Promise<T>) {
  return transaction(
    ['Ticket', 'TicketReferenceMapping', 'TicketSubTicketMapping', 'SubTicket', 'Stage', 'Board', 'User', 'TicketActivity', 'Message', 'Resource', 'ResourceAccess', 'UserGroupMapping'],
    'dependency graph write: reauthorize both endpoints and serialize with sub-ticket linking', db,
    async tx => {
      const actor = await withWorkspaceRole(tx, requestActor);
      if (!(await tryAdvisoryXactLock(tx, ['TicketReferenceMapping', 'TicketSubTicketMapping'],
        'dependency graph mutation shares the sub-ticket workspace lock', `link-subticket:ws:${actor.workspaceId}`))) {
        throw new DependencyError('DEPENDENCY_BUSY', 'Another dependency change is in progress; retry');
      }
      return fn(tx, actor);
    },
    { timeout: 15_000 },
  );
}

const CLEARED_OVERRIDE = { overriddenAt: null, overriddenBy: null, overrideReason: null } as const;

export async function createBlocksTx(tx: Tx, actor: DependencyActor, input: CreateBlocksInput) {
  const { blocker, dependent } = await endpoints(tx, actor, input.sourceTicketId, input.targetTicketId);
  await validateSettings(tx, blocker, dependent, input);
  const existing = await tx.ticketReferenceMapping.findFirst({ where: {
    workspaceId: actor.workspaceId, sourceTicketId: blocker.id, targetTicketId: dependent.id, relationType: 'BLOCKS',
  } });
  if (existing) throw new DependencyError('DEPENDENCY_EXISTS', 'This dependency already exists');
  const id = uuidv4();
  const candidate = toEdges([{ ...input, id, relationType: 'BLOCKS' }], [], [])[0]!;
  await assertNoDependencyCycle(tx, actor.workspaceId, candidate);
  const result = await tx.ticketReferenceMapping.create({ data: {
    ...input, id, workspaceId: actor.workspaceId, relationType: 'BLOCKS', origin: 'MANUAL', createdBy: actor.userId,
  } });
  await recordDependencyChange(tx, actor, [blocker, dependent], 'added');
  // A blocker that is already finished will never move into its satisfying stage, so the edge
  // is settled against where it is now, not left waiting for a move.
  await settleOutgoingEdges(tx, blocker.id);
  const blockerRow = await tx.ticket.findUnique({
    where: { id: blocker.id },
    select: { assignedTo: true },
  });
  return { id: result.id, blockerTicketId: blocker.id, blockerAssignee: blockerRow?.assignedTo ?? null };
}

export async function changeBlocksTx(tx: Tx, actor: DependencyActor, id: string, operation: 'update' | 'delete' | 'satisfy', settings?: DependencySettings) {
  const row = await tx.ticketReferenceMapping.findFirst({ where: { id, workspaceId: actor.workspaceId, relationType: 'BLOCKS' } });
  if (!row) throw new DependencyError('DEPENDENCY_NOT_FOUND', 'Dependency not found', 404);
  const { blocker, dependent } = await endpoints(tx, actor, row.sourceTicketId, row.targetTicketId);
  // Any change to a hard dependency needs an admin, whatever the new strength says: a "hard" edge
  // that also moves its guarded stage later, or its satisfying stage earlier, is a softer gate.
  await assertCanRelaxHard(tx, actor, dependent.boardId, row);
  if (operation === 'update') {
    if (!settings) throw new DependencyError('DEPENDENCY_SETTINGS', 'Dependency settings required', 400);
    await validateSettings(tx, blocker, dependent, settings);
    const candidate = toEdges([{ ...row, ...settings }], [], [])[0]!;
    await assertNoDependencyCycle(tx, actor.workspaceId, candidate);
    // New settings are a new rule: an earlier override of the old rule does not carry over.
    await tx.ticketReferenceMapping.update({ where: { id }, data: { ...settings, ...CLEARED_OVERRIDE } });
    await settleOutgoingEdges(tx, blocker.id);
  } else if (operation === 'delete') {
    await tx.ticketReferenceMapping.delete({ where: { id } });
  } else {
    if (row.satisfiedAt) return { id };
    await tx.ticketReferenceMapping.update({ where: { id }, data: { satisfiedAt: new Date() } });
  }
  await recordDependencyChange(tx, actor, [blocker, dependent], operation === 'satisfy' ? 'marked as satisfied' : operation === 'delete' ? 'removed' : 'updated');
  return { id };
}

export async function updateSubTicketGatingTx(tx: Tx, actor: DependencyActor, id: string, settings: DependencySettings) {
  const mapping = await tx.ticketSubTicketMapping.findFirst({ where: { id, workspaceId: actor.workspaceId } });
  const subTicket = mapping ? await tx.subTicket.findFirst({ where: { id: mapping.subTicketId, workspaceId: actor.workspaceId } }) : null;
  if (!mapping || !subTicket?.mappedTicketId) throw new DependencyError('DEPENDENCY_NOT_FOUND', 'Mapped sub-ticket not found', 404);
  const { blocker, dependent } = await endpoints(tx, actor, subTicket.mappedTicketId, mapping.ticketId);
  if (!(await canEditDependencyTicket(tx, actor, dependent))) throw new DependencyError('DEPENDENCY_FORBIDDEN', 'You must be able to edit the parent ticket', 403);
  // As for BLOCKS edges: any change to a hard gate, not only a softer strength, needs an admin.
  await assertCanRelaxHard(tx, actor, dependent.boardId, mapping);
  await validateSettings(tx, blocker, dependent, { ...settings, satisfiedStageId: null });
  const candidate = toEdges([], [{ ...mapping, ...settings }], [subTicket])[0]!;
  await assertNoDependencyCycle(tx, actor.workspaceId, candidate);
  await tx.ticketSubTicketMapping.update({ where: { id }, data: { strength: settings.strength, gatedStageId: settings.gatedStageId, ...CLEARED_OVERRIDE } });
  await recordDependencyChange(tx, actor, [dependent], 'sub-ticket gating updated');
  return { id };
}

const NUDGE_COOLDOWN_MS = 60 * 60 * 1000;

/**
 * Asks the owner of a blocking ticket for an update. The caller must be able to read the ticket
 * that is waiting (that is who has a reason to ask), but not necessarily the blocker, so the thread
 * message is generic and names nobody. One nudge per person per blocker per hour.
 */
export async function nudgeBlockerTx(tx: Tx, actor: DependencyActor, edgeId: string) {
  const reference = await tx.ticketReferenceMapping.findFirst({
    where: { id: edgeId, workspaceId: actor.workspaceId, relationType: 'BLOCKS' },
    select: { sourceTicketId: true, targetTicketId: true, satisfiedAt: true },
  });
  let blockerId = reference?.sourceTicketId;
  let dependentId = reference?.targetTicketId;
  let satisfied = reference?.satisfiedAt != null;
  if (!reference) {
    const mapping = await tx.ticketSubTicketMapping.findFirst({
      where: { id: edgeId, workspaceId: actor.workspaceId },
      select: { ticketId: true, subTicketId: true, satisfiedAt: true },
    });
    const sub = mapping
      ? await tx.subTicket.findFirst({
          where: { id: mapping.subTicketId, workspaceId: actor.workspaceId },
          select: { mappedTicketId: true },
        })
      : null;
    blockerId = sub?.mappedTicketId ?? undefined;
    dependentId = mapping?.ticketId;
    satisfied = mapping?.satisfiedAt != null;
  }
  if (!blockerId || !dependentId) {
    throw new DependencyError('DEPENDENCY_NOT_FOUND', 'Dependency not found', 404);
  }
  const [blocker, dependent] = await Promise.all(
    [blockerId, dependentId].map((id) =>
      tx.ticket.findUnique({ where: { id }, select: { ...TICKET_SCOPE_SELECT, assignedTo: true } }),
    ),
  );
  // The same error for a missing edge and an unreadable dependent: no existence oracle.
  if (!blocker || !dependent || !(await canReadTicket(tx, actor, dependent))) {
    throw new DependencyError('DEPENDENCY_NOT_FOUND', 'Dependency not found', 404);
  }
  if (satisfied) {
    throw new DependencyError('DEPENDENCY_SATISFIED', 'This dependency is already satisfied', 409);
  }
  const recent = await tx.ticketActivity.findFirst({
    where: {
      ticketId: blocker.id,
      updatedBy: actor.userId,
      activityType: ActivityType.REFERENCE_TICKET,
      timestamp: { gt: new Date(Date.now() - NUDGE_COOLDOWN_MS) },
      value: { path: ['action'], equals: 'nudged' },
    },
    select: { id: true },
  });
  if (recent) {
    throw new DependencyError('DEPENDENCY_NUDGE_RECENT', 'You already nudged this ticket in the last hour', 429);
  }
  await recordDependencyChange(tx, actor, [blocker], 'nudged', {
    message: 'A ticket waiting on this one has asked for an update.',
  });
  return { blockerTicketId: blocker.id, blockerAssignee: blocker.assignedTo, channelId: blocker.channelId };
}

// Named operations. The transaction helper above takes a callback, so it stays private to this
// file: every way into the database from here is a named operation that owns its logic.

export const createBlocksOp = (actor: DependencyActor, input: CreateBlocksInput) =>
  withDependencyWrite(actor, (tx, resolved) => createBlocksTx(tx, resolved, input));

export const updateBlocksOp = (actor: DependencyActor, id: string, input: DependencySettings) =>
  withDependencyWrite(actor, (tx, resolved) => changeBlocksTx(tx, resolved, id, 'update', input));

export const deleteBlocksOp = (actor: DependencyActor, id: string) =>
  withDependencyWrite(actor, (tx, resolved) => changeBlocksTx(tx, resolved, id, 'delete'));

export const markSatisfiedOp = (actor: DependencyActor, id: string) =>
  withDependencyWrite(actor, (tx, resolved) => changeBlocksTx(tx, resolved, id, 'satisfy'));

export const updateSubTicketGatingOp = (actor: DependencyActor, id: string, input: DependencySettings) =>
  withDependencyWrite(actor, (tx, resolved) => updateSubTicketGatingTx(tx, resolved, id, input));

export function nudgeBlockerOp(actor: DependencyActor, edgeId: string) {
  return transaction(
    ['Ticket', 'TicketReferenceMapping', 'TicketSubTicketMapping', 'SubTicket', 'TicketActivity', 'Message', 'User', 'Channel'],
    'dependency nudge: check the viewer can read the waiting ticket, rate-limit, then post a generic thread message on the blocker; tx is not ACL-wrapped',
    db,
    async (tx) => nudgeBlockerTx(tx, await withWorkspaceRole(tx, actor), edgeId),
    { timeout: 15_000 },
  );
}
