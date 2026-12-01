import type { Prisma } from '@prisma/client';
import {
  dependencyLatenessDays,
  meetsSatisfiedWhen,
  type DependencyContext,
  type DependencyDate,
} from '@xyne/shared';
import { db } from '@/database/client';
import { TICKET_SCOPE_SELECT } from '@/services/subTicketLinkService';
import { getTicketBotActorId } from '@/utils/etaNotificationUtils';
import { touchTickets } from './dependencyTouch';
import { transaction } from '../base';
import { loadDependencyContext, loadDependencyGraph } from '../dependencyGraph';
import { recordDependencyChange } from './dependencyService';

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

const EFFECT_TABLES = [
  'Ticket', 'TicketReferenceMapping', 'TicketSubTicketMapping', 'SubTicket', 'Stage',
  'StageTransition', 'Board', 'TicketStageEta', 'TicketAssignment', 'TicketActivity', 'Message', 'User',
] as const;

const NOTICE_TEXT: Record<DependencyNoticeKind, { action: string; message: (days?: number) => string }> = {
  unblocked: {
    action: 'unblocked',
    message: () => 'Unblocked: a blocking ticket reached the stage this ticket was waiting for.',
  },
  review: {
    action: 'needs review',
    message: () =>
      'Needs review: a blocking ticket was cancelled or archived, so this ticket was not unblocked automatically.',
  },
  at_risk: {
    action: 'at risk',
    message: (days) =>
      `At risk: a blocking ticket is now expected ${days ?? 1} day${days === 1 ? '' : 's'} after this ticket's due date.`,
  },
  recovered: {
    action: 'no longer at risk',
    message: () => 'No longer at risk: blocking tickets are now expected before this ticket is due.',
  },
};

/**
 * A blocker moved: stamp every edge it has just satisfied, flag BLOCKS edges whose blocker was
 * cancelled or archived, and say who needs to be told. Idempotent: every write is conditional on
 * the edge's current state, so a retried or duplicated call changes and reports nothing.
 */
export async function applyBlockerProgress(
  ticketId: string,
  options: { archived?: boolean } = {},
): Promise<DependencyNotice[]> {
  return transaction(
    [...EFFECT_TABLES],
    'dependency satisfaction: stamp satisfiedAt / reviewNeededAt on edges where this ticket is the blocker; conditional updates keep it idempotent; tx is not ACL-wrapped',
    db,
    async (tx) => {
      const ticket = await tx.ticket.findUnique({
        where: { id: ticketId },
        select: { id: true, workspaceId: true, boardId: true, stageName: true, isArchived: true },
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
      const entered = stages.find((stage) => stage.name === ticket.stageName);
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
    },
    { timeout: 15_000 },
  );
}

/** Subset of a ticket's fields as they were before the change that triggered the watcher. */
export interface DependencyRiskBefore {
  stageName?: string | null | undefined;
  eta?: DependencyDate | null | undefined;
}

/**
 * A ticket's stage or due date changed: re-evaluate At risk for every ticket that depends on it
 * and for the ticket itself, and report only the ones whose state flipped. Dates that cannot be
 * compared never produce a flip.
 */
export async function detectRiskFlips(
  ticketId: string,
  before: DependencyRiskBefore,
  alreadyUnblocked: ReadonlySet<string>,
): Promise<DependencyNotice[]> {
  return transaction(
    [...EFFECT_TABLES],
    'dependency at-risk watcher: compare lateness before and after a stage or ETA change; read-only, tx is not ACL-wrapped',
    db,
    async (tx) => {
      const ticket = await tx.ticket.findUnique({
        where: { id: ticketId },
        select: { id: true, workspaceId: true },
      });
      if (!ticket) {
        return [];
      }
      const { edges: touching } = await loadDependencyGraph(tx, ticket.workspaceId, [ticket.id]);
      const affected = new Set<string>();
      for (const edge of touching) {
        if (edge.satisfiedAt != null) {
          continue;
        }
        if (edge.blockerTicketId === ticket.id) {
          affected.add(edge.dependentTicketId);
        }
        if (edge.dependentTicketId === ticket.id) {
          affected.add(ticket.id);
        }
      }
      if (affected.size === 0) {
        return [];
      }
      const { edges } = await loadDependencyGraph(tx, ticket.workspaceId, [...affected]);
      const ids = [...new Set([...affected, ...edges.flatMap((e) => [e.blockerTicketId, e.dependentTicketId])])];
      const after = await loadDependencyContext(tx, ticket.workspaceId, ids);
      const beforeTickets = new Map(after.ticketsById);
      const beforeContext: DependencyContext = { ...after, ticketsById: beforeTickets };
      const current = after.ticketsById.get(ticket.id);
      if (current) {
        beforeTickets.set(ticket.id, {
          ...current,
          stageName: before.stageName ?? current.stageName,
          eta: before.eta === undefined ? current.eta : before.eta,
          // The visit that was active before the move is closed now; without its deadline a
          // milestone-based ready date is unknown, and an unknown date never creates risk.
          activeStageEta: before.stageName == null ? current.activeStageEta : null,
        });
      }
      const notices: DependencyNotice[] = [];
      for (const dependentId of affected) {
        const dependent = after.ticketsById.get(dependentId);
        const previous = beforeContext.ticketsById.get(dependentId);
        if (!dependent || !previous) {
          continue;
        }
        const wasLate = dependencyLatenessDays(previous, edges, beforeContext);
        const isLate = dependencyLatenessDays(dependent, edges, after);
        if (wasLate === 0 && isLate > 0) {
          notices.push({ kind: 'at_risk', dependentTicketId: dependentId, days: isLate });
        } else if (wasLate > 0 && isLate === 0 && !alreadyUnblocked.has(dependentId)) {
          notices.push({ kind: 'recovered', dependentTicketId: dependentId });
        }
      }
      return notices;
    },
    { isolationLevel: 'RepeatableRead', timeout: 15_000 },
  );
}

export interface DeliveredNotice {
  notice: DependencyNotice;
  ticketId: string;
  channelId: string;
  recipients: string[];
  /** The system actor the thread message was posted as. */
  botId: string;
}

/**
 * Writes the dependent ticket's timeline entry and thread message, and returns the people who
 * should get an activity-feed notification: its assignee, its reporter and its role assignees.
 */
export async function recordNotices(
  notices: readonly DependencyNotice[],
): Promise<DeliveredNotice[]> {
  if (notices.length === 0) {
    return [];
  }
  const delivered: DeliveredNotice[] = [];
  for (const notice of notices) {
    const result = await transaction(
      [...EFFECT_TABLES],
      'dependency notice: write the dependent ticket timeline entry and system thread message; tx is not ACL-wrapped',
      db,
      async (tx: Tx) => {
        const ticket = await tx.ticket.findUnique({
          where: { id: notice.dependentTicketId },
          select: { ...TICKET_SCOPE_SELECT, assignedTo: true, createdBy: true },
        });
        if (!ticket) {
          return null;
        }
        const assignments = await tx.ticketAssignment.findMany({
          where: { ticketId: ticket.id },
          select: { userId: true },
        });
        const botId = await getTicketBotActorId(ticket.workspaceId);
        const text = NOTICE_TEXT[notice.kind];
        await recordDependencyChange(
          tx,
          { userId: botId, workspaceId: ticket.workspaceId, role: '' },
          [ticket],
          text.action,
          { message: text.message(notice.days) },
        );
        const recipients = [
          ticket.assignedTo,
          ticket.createdBy,
          ...assignments.map((row) => row.userId),
        ].filter((id, index, all): id is string => Boolean(id) && all.indexOf(id) === index);
        return { ticketId: ticket.id, channelId: ticket.channelId, recipients, botId };
      },
      { timeout: 15_000 },
    );
    if (result) {
      delivered.push({ notice, ...result });
    }
  }
  return delivered;
}
