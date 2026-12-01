import { createHmac } from 'node:crypto';
import { config } from '@/config/env';
import { projectDependencyEdges } from '@/services/dependencies/projection';
import type { Prisma, PrismaClient } from '@prisma/client';
import { dependencyPolicy, deriveDependencyState, withCurrentSatisfaction } from '@xyne/shared';
import { ACLFactory } from '@/database/acl';
import { db } from '@/database/client';
import { transaction } from '../base';
import { loadDependencyContext, loadDependencyGraph } from '../dependencyGraph';
import { withWorkspaceRole, type SubTicketLinkActor } from '@/services/subTicketLinkService';

type ChainEdge = { blockerTicketId: string; dependentTicketId: string; satisfiedAt?: unknown };

/** Transitive counts of unsatisfied blockers (upstream) and dependents (downstream) per ticket. */
export function chainSizes(
  ids: readonly string[],
  edges: readonly ChainEdge[],
): Map<string, { upstream: number; downstream: number }> {
  const open = edges.filter(edge => edge.satisfiedAt == null);
  const down = new Map<string, string[]>();
  const up = new Map<string, string[]>();
  for (const edge of open) {
    down.set(edge.blockerTicketId, [...(down.get(edge.blockerTicketId) ?? []), edge.dependentTicketId]);
    up.set(edge.dependentTicketId, [...(up.get(edge.dependentTicketId) ?? []), edge.blockerTicketId]);
  }
  const reach = (start: string, graph: Map<string, string[]>): number => {
    const seen = new Set<string>([start]);
    const stack = [start];
    while (stack.length > 0) {
      for (const next of graph.get(stack.pop()!) ?? []) {
        if (!seen.has(next)) { seen.add(next); stack.push(next); }
      }
    }
    return seen.size - 1;
  };
  return new Map(ids.map(id => [id, { upstream: reach(id, up), downstream: reach(id, down) }]));
}

/**
 * Zero row permissions cannot mask columns. BLOCKS is excluded from raw sync; this batch
 * transport never returns a hidden ticket id (including ids in paths, stage refs or errors).
 */
export function readDependencies(requestActor: SubTicketLinkActor, requestedIds: readonly string[]) {
  return transaction(
    ['Ticket', 'TicketReferenceMapping', 'TicketSubTicketMapping', 'SubTicket', 'Stage', 'StageTransition', 'Board', 'TicketStageEta', 'User'],
    'privacy-safe dependency batch: privileged graph calculation followed by endpoint redaction', db,
    async tx => {
      const actor = await withWorkspaceRole(tx, requestActor);
      const acl = ACLFactory.getACL('ticket', {
        userId: actor.userId, workspaceId: actor.workspaceId, role: actor.role,
      }, tx as unknown as PrismaClient);
      const where = await acl.getWhereClause() as Prisma.TicketWhereInput | null;
      if (!where) return { edges: [], tickets: [], boards: [], stages: [], states: {} };
      const ownTickets = await tx.ticket.findMany({
        where: { AND: [{ workspaceId: actor.workspaceId, id: { in: [...requestedIds] } }, where] },
        select: { id: true },
      });
      const ids = ownTickets.map(ticket => ticket.id);
      const { edges } = await loadDependencyGraph(tx, actor.workspaceId, ids);
      const allIds = [...new Set([...ids, ...edges.flatMap(edge => [edge.blockerTicketId, edge.dependentTicketId])])];
      const tickets = await tx.ticket.findMany({
        where: { AND: [{ workspaceId: actor.workspaceId, id: { in: allIds } }, where] },
        select: { id: true, title: true, xyneId: true, boardId: true, stageName: true, assignedTo: true, eta: true },
      });
      const visible = new Set(tickets.map(ticket => ticket.id));
      const context = await loadDependencyContext(tx, actor.workspaceId, allIds);
      // State is what the gate would see: an edge whose blocker already meets its rule is satisfied,
      // even if the stamp has not been written yet.
      const liveEdges = withCurrentSatisfaction(edges, context);
      const safeEdges = projectDependencyEdges(edges, visible, id =>
        createHmac('sha256', config.jwt.secret).update(JSON.stringify([actor.workspaceId, actor.userId, id])).digest('hex'),
      );
      const publicIds = new Map(edges.map((edge, index) => [edge.id, safeEdges[index]!.id]));
      // Counts only, never ids: how much work sits upstream and downstream of each ticket.
      const chains = edges.length > 0
        ? chainSizes(ids, (await loadDependencyGraph(tx, actor.workspaceId)).edges)
        : new Map<string, { upstream: number; downstream: number }>();
      const states = Object.fromEntries(ids.map(id => {
        const ticket = context.ticketsById.get(id);
        const state = ticket && deriveDependencyState(ticket, liveEdges, context, Date.now());
        return [id, state ? {
          primary: state.primary,
          blockedBy: state.blockedBy.map(edge => publicIds.get(edge.id)!),
          blocking: state.blocking.map(edge => publicIds.get(edge.id)!),
          ...(state.atRiskDays == null ? {} : { atRiskDays: state.atRiskDays }),
          chain: chains.get(id) ?? { upstream: 0, downstream: 0 },
        } : null];
      }));
      const visibleBoards = new Set(tickets.map(ticket => ticket.boardId));
      return {
        edges: safeEdges, tickets, states,
        boards: [...context.boardsById.values()].filter(board => visibleBoards.has(board.id)).map(board => ({
          id: board.id, boardType: board.boardType, metadata: { dependencyPolicy: dependencyPolicy(board.metadata) },
        })),
        stages: [...context.stagesByBoard].filter(([boardId]) => visibleBoards.has(boardId)).flatMap(([, stages]) => stages.map(stage => ({
          id: stage.id, boardId: stage.boardId, name: stage.name, sequenceNumber: stage.sequenceNumber,
          defaultTicketStatusV2: stage.defaultTicketStatusV2, eta: stage.eta,
        }))),
      };
    },
    { isolationLevel: 'RepeatableRead', timeout: 15_000 },
  );
}
