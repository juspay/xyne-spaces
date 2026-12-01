import type { Prisma, PrismaClient } from '@prisma/client';
import { ACLFactory } from '@/database/acl';
import { db } from '@/database/client';
import { canReadTicket, TICKET_SCOPE_SELECT, withWorkspaceRole, type SubTicketLinkActor } from '@/services/subTicketLinkService';
import { transaction } from '../base';
import { loadDependencyGraph } from '../dependencyGraph';
import { canEditDependencyTicket } from './dependencyService';

const QUERY_TABLES = [
  'Ticket', 'TicketReferenceMapping', 'TicketSubTicketMapping', 'SubTicket', 'Stage', 'Board',
  'Channel', 'Resource', 'ResourceAccess', 'UserGroupMapping', 'User',
] as const;

export type DependencyFilterKind =
  | 'HAS_OPEN_BLOCKERS'
  | 'BLOCKING_OTHERS'
  | 'WAITING_ON_ME'
  | 'NEEDS_REVIEW';

/** Upper bound on ids returned to a client: it is a filter hint, not an export. */
const FILTER_ID_LIMIT = 2000;

/**
 * Ids of the tickets the viewer can read that match a dependency filter. Dependency edges are not
 * synced to clients (a raw row would reveal tickets the viewer cannot read), so the dashboard
 * filters its loaded list against this server-evaluated set.
 */
export function listTicketIdsByDependencyFilter(
  requestActor: SubTicketLinkActor,
  kind: DependencyFilterKind,
  boardId?: string,
): Promise<{ ticketIds: string[]; truncated: boolean }> {
  return transaction(
    [...QUERY_TABLES],
    'dependency filter: evaluate open edges workspace-wide, then keep only tickets the viewer can read; read-only, tx is not ACL-wrapped',
    db,
    async (tx) => {
      const actor = await withWorkspaceRole(tx, requestActor);
      const acl = ACLFactory.getACL(
        'ticket',
        { userId: actor.userId, workspaceId: actor.workspaceId, role: actor.role },
        tx as unknown as PrismaClient,
      );
      const readable = (await acl.getWhereClause()) as Prisma.TicketWhereInput | null;
      if (!readable) {
        return { ticketIds: [], truncated: false };
      }
      const { edges } = await loadDependencyGraph(tx, actor.workspaceId);
      const open = edges.filter((edge) => edge.satisfiedAt == null);
      let candidates: string[];
      if (kind === 'BLOCKING_OTHERS') {
        candidates = open.map((edge) => edge.blockerTicketId);
      } else if (kind === 'NEEDS_REVIEW') {
        candidates = open.filter((edge) => edge.reviewNeededAt != null).map((edge) => edge.dependentTicketId);
      } else if (kind === 'WAITING_ON_ME') {
        const blockerIds = [...new Set(open.map((edge) => edge.blockerTicketId))];
        const mine = new Set(
          (
            await tx.ticket.findMany({
              where: { id: { in: blockerIds }, workspaceId: actor.workspaceId, assignedTo: actor.userId },
              select: { id: true },
            })
          ).map((ticket) => ticket.id),
        );
        candidates = open.filter((edge) => mine.has(edge.blockerTicketId)).map((edge) => edge.dependentTicketId);
      } else {
        candidates = open.map((edge) => edge.dependentTicketId);
      }
      const unique = [...new Set(candidates)];
      if (unique.length === 0) {
        return { ticketIds: [], truncated: false };
      }
      const rows = await tx.ticket.findMany({
        where: {
          AND: [
            { id: { in: unique }, workspaceId: actor.workspaceId, isArchived: false },
            ...(boardId ? [{ boardId }] : []),
            readable,
          ],
        },
        select: { id: true },
        take: FILTER_ID_LIMIT + 1,
      });
      return {
        ticketIds: rows.slice(0, FILTER_ID_LIMIT).map((row) => row.id),
        truncated: rows.length > FILTER_ID_LIMIT,
      };
    },
    { isolationLevel: 'RepeatableRead', timeout: 20_000 },
  );
}

export interface OpenChild {
  ticketId: string;
  xyneId: string | null;
  boardType: string;
  /** First CANCELLED stage on the child's board, or null when the board has none. */
  cancelStageName: string | null;
  editable: boolean;
}

/**
 * The parent's sub-tickets that are still open, with whether the viewer may move each one.
 * Children the viewer cannot read are counted, never described.
 */
export function listOpenChildren(
  requestActor: SubTicketLinkActor,
  parentTicketId: string,
): Promise<{ children: OpenChild[]; restrictedCount: number }> {
  return transaction(
    [...QUERY_TABLES],
    'cancel open sub-tickets: list the parent children the viewer may cancel; read-only, tx is not ACL-wrapped',
    db,
    async (tx) => {
      const actor = await withWorkspaceRole(tx, requestActor);
      const parent = await tx.ticket.findUnique({ where: { id: parentTicketId }, select: TICKET_SCOPE_SELECT });
      if (!parent || !(await canReadTicket(tx, actor, parent))) {
        return { children: [], restrictedCount: 0 };
      }
      const mappings = await tx.ticketSubTicketMapping.findMany({
        where: { ticketId: parent.id, workspaceId: actor.workspaceId },
        select: { subTicketId: true },
      });
      const subTickets = mappings.length
        ? await tx.subTicket.findMany({
            where: { id: { in: mappings.map((row) => row.subTicketId) }, workspaceId: actor.workspaceId },
            select: { mappedTicketId: true },
          })
        : [];
      const childIds = subTickets.map((row) => row.mappedTicketId).filter((id): id is string => id != null);
      if (childIds.length === 0) {
        return { children: [], restrictedCount: 0 };
      }
      const open = await tx.ticket.findMany({
        where: {
          id: { in: childIds },
          workspaceId: actor.workspaceId,
          isArchived: false,
          statusV2: { notIn: ['COMPLETED', 'CANCELLED'] },
        },
        select: { ...TICKET_SCOPE_SELECT },
      });
      const children: OpenChild[] = [];
      let restrictedCount = 0;
      for (const child of open) {
        if (!(await canReadTicket(tx, actor, child))) {
          restrictedCount += 1;
          continue;
        }
        const [board, cancelStage] = await Promise.all([
          tx.board.findUnique({ where: { id: child.boardId }, select: { boardType: true } }),
          tx.stage.findFirst({
            where: { boardId: child.boardId, defaultTicketStatusV2: 'CANCELLED' },
            orderBy: { sequenceNumber: 'asc' },
            select: { name: true },
          }),
        ]);
        children.push({
          ticketId: child.id,
          xyneId: child.xyneId,
          boardType: board?.boardType ?? 'DEFAULT',
          cancelStageName: cancelStage?.name ?? null,
          editable: await canEditDependencyTicket(tx, actor, child),
        });
      }
      return { children, restrictedCount };
    },
    { timeout: 20_000 },
  );
}
