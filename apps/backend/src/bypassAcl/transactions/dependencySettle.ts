import type { Prisma } from '@prisma/client';
import { meetsSatisfiedWhen, resolveEnteredStage } from '@xyne/shared';
import { loadDependencyGraph } from '../dependencyGraph';
import { touchTickets } from './dependencyTouch';

type Tx = Prisma.TransactionClient;

/** What happened to a dependent ticket, in words that never name the other ticket. */
export type DependencyNoticeKind = 'unblocked' | 'review' | 'at_risk' | 'recovered';

export interface DependencyNotice {
  kind: DependencyNoticeKind;
  /** The ticket whose assignee and reporter should hear about it. */
  dependentTicketId: string;
  /** Whole days late, for at_risk. */
  days?: number;
}

/**
 * Stamps every outgoing edge of a blocker that its current position satisfies, and flags BLOCKS
 * edges whose blocker was cancelled or archived. Idempotent: each write is conditional on the
 * edge's current state, so running it again changes and reports nothing.
 *
 * Runs after a blocker moves, and also when an edge is made or edited, because a blocker that
 * is already finished when the edge appears will never "move into" the satisfying stage.
 * A write that only set a terminal status counts as entering the first stage with that status.
 */
export async function settleOutgoingEdges(
  tx: Tx,
  ticketId: string,
  options: { archived?: boolean } = {},
): Promise<DependencyNotice[]> {
  const ticket = await tx.ticket.findUnique({
    where: { id: ticketId },
    select: { id: true, workspaceId: true, boardId: true, stageName: true, statusV2: true, isArchived: true },
  });
  if (!ticket) {
    return [];
  }
  const { edges } = await loadDependencyGraph(tx, ticket.workspaceId, [ticket.id]);
  const outgoing = edges.filter(
    (edge) => edge.blockerTicketId === ticket.id && edge.satisfiedAt == null,
  );
  if (outgoing.length === 0) {
    return [];
  }
  const [board, stages] = await Promise.all([
    tx.board.findUnique({
      where: { id: ticket.boardId },
      select: { id: true, boardType: true, metadata: true },
    }),
    tx.stage.findMany({ where: { boardId: ticket.boardId } }),
  ]);
  const entered = board ? resolveEnteredStage(ticket, board, stages) : undefined;
  if (!board || !entered) {
    return [];
  }
  const archived = options.archived === true || ticket.isArchived;
  const now = new Date();
  const notices: DependencyNotice[] = [];
  const changedDependents = new Set<string>();
  for (const edge of outgoing) {
    const satisfied = !archived && meetsSatisfiedWhen(edge, board, stages, entered);
    const needsReview =
      !satisfied &&
      edge.kind === 'BLOCKS' &&
      edge.reviewNeededAt == null &&
      (archived || entered.defaultTicketStatusV2 === 'CANCELLED');
    if (satisfied) {
      const where = { id: edge.id, workspaceId: ticket.workspaceId, satisfiedAt: null };
      const { count } =
        edge.kind === 'BLOCKS'
          ? await tx.ticketReferenceMapping.updateMany({ where, data: { satisfiedAt: now } })
          : await tx.ticketSubTicketMapping.updateMany({ where, data: { satisfiedAt: now } });
      // Sub-ticket completion already has its own timeline; only BLOCKS edges notify.
      if (count === 1) changedDependents.add(edge.dependentTicketId);
      if (count === 1 && edge.kind === 'BLOCKS') {
        notices.push({ kind: 'unblocked', dependentTicketId: edge.dependentTicketId });
      }
    } else if (needsReview) {
      const { count } = await tx.ticketReferenceMapping.updateMany({
        where: { id: edge.id, workspaceId: ticket.workspaceId, satisfiedAt: null, reviewNeededAt: null },
        data: { reviewNeededAt: now },
      });
      if (count === 1) {
        changedDependents.add(edge.dependentTicketId);
        notices.push({ kind: 'review', dependentTicketId: edge.dependentTicketId });
      }
    }
  }
  // Open boards re-read dependency state when a ticket row they hold changes.
  await touchTickets(tx, [...changedDependents]);
  return notices;
}
