import type { Prisma, PrismaClient } from '@prisma/client';
import {
  decideDependencyGate,
  evaluateDependencyGate,
  withCurrentSatisfaction,
  type DependencyEdge,
  type DependencyGateEvaluation,
  type DependencyOverrideInput,
} from '@xyne/shared';
import { ACLFactory } from '@/database/acl';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { DependencyGateError } from '@/services/dependencies/types';
import { TICKET_SCOPE_SELECT } from '@/services/subTicketLinkService';
import { transaction } from '../base';
import { loadDependencyContext, loadDependencyGraph } from '../dependencyGraph';
import { recordDependencyChange } from './dependencyService';

export interface DependencyGateRequest {
  ticketId: string;
  /**
   * The ticket's workspace, when the caller already has it. Kept for callers that pass it.
   */
  workspaceId?: string | undefined;
  /** The stage the write is entering. Omit when the write does not name a stage. */
  stageName?: string | null | undefined;
  /** A status-only write. COMPLETED/CANCELLED count as entering that status's first stage. */
  statusV2?: string | null | undefined;
  userId: string;
  isAutomation?: boolean | undefined;
  override?: DependencyOverrideInput | null | undefined;
}

export interface DependencyGateClearance {
  /** Edges whose gate this move passes through with an override. */
  overridden: readonly DependencyEdge[];
  /**
   * Call once the stage move has committed. It stamps the override on each edge and writes the
   * audit trail, so a refused or failed move never leaves an override behind.
   */
  commit(): Promise<void>;
}

const NO_GATE: DependencyGateClearance = { overridden: [], commit: async () => undefined };

const GATE_TABLES = [
  'Ticket', 'TicketReferenceMapping', 'TicketSubTicketMapping', 'SubTicket', 'Stage',
  'StageTransition', 'Board', 'TicketStageEta', 'User',
] as const;

type GateTx = Prisma.TransactionClient;

interface GateEvaluationContext {
  workspaceId: string;
  ticketId: string;
  evaluation: DependencyGateEvaluation;
}

/**
 * Loads a dependent ticket's unsatisfied incoming edges and classifies the stage the request is
 * entering. Returns null when nothing can gate it: the feature is off, there are no unsatisfied
 * edges, the write names no stage, or the target stage is not locked.
 */
async function evaluateGate(
  tx: GateTx,
  request: Pick<DependencyGateRequest, 'ticketId' | 'stageName' | 'statusV2'>,
): Promise<GateEvaluationContext | null> {
  const ticket = await tx.ticket.findUnique({
    where: { id: request.ticketId },
    select: { id: true, workspaceId: true, boardId: true, stageName: true, statusV2: true, eta: true },
  });
  if (!ticket) {
    return null;
  }
  const { edges: allEdges } = await loadDependencyGraph(tx, ticket.workspaceId, [ticket.id]);
  const edges = allEdges.filter(
    (edge) => edge.dependentTicketId === ticket.id && edge.satisfiedAt == null,
  );
  if (edges.length === 0) {
    return null;
  }
  const ids = [ticket.id, ...edges.map((edge) => edge.blockerTicketId)];
  const context = await loadDependencyContext(tx, ticket.workspaceId, ids);
  const contextTicket = context.ticketsById.get(ticket.id);
  if (!contextTicket) {
    return null;
  }
  // An edge whose blocker already meets its rule does not gate, even if its stamp is missing
  // (a blocker that was finished before the edge was made, or an effect that failed to write).
  const evaluation = evaluateDependencyGate(
    contextTicket,
    { stageName: request.stageName, statusV2: request.statusV2 },
    withCurrentSatisfaction(edges, context),
    context,
  );
  if (evaluation.hard.length === 0 && evaluation.soft.length === 0) {
    return null;
  }
  return { workspaceId: ticket.workspaceId, ticketId: ticket.id, evaluation };
}

/**
 * The one stage-move gate. Every writer that changes a ticket's stage calls this before it
 * writes, whether it is a Zero mutator, a REST controller, an automation or a webhook.
 *
 * - No unsatisfied edge locks the target stage: returns a no-op clearance.
 * - A hard gate, or a soft gate with no reason: throws DependencyGateError.
 * - Otherwise returns a clearance whose commit() persists the override after the move.
 *
 * FLOW boards are never gated.
 */
export async function assertDependencyGate(
  request: DependencyGateRequest,
): Promise<DependencyGateClearance> {
  const decided = await transaction(
    [...GATE_TABLES],
    'dependency gate: read the dependent ticket, its edges and board context to classify a stage move; read-only, tx is not ACL-wrapped',
    db,
    async (tx) => {
      const gated = await evaluateGate(tx, request);
      if (!gated) {
        return null;
      }
      const decision = decideDependencyGate({
        hard: gated.evaluation.hard,
        soft: gated.evaluation.soft,
        policy: gated.evaluation.policy,
        isAutomation: request.isAutomation === true,
        override: request.override,
      });
      return { decision, workspaceId: gated.workspaceId, ticketId: gated.ticketId };
    },
    { isolationLevel: 'RepeatableRead', timeout: 15_000 },
  );

  if (!decided) {
    return NO_GATE;
  }
  const { decision, workspaceId, ticketId } = decided;
  if (!decision.allowed) {
    throw new DependencyGateError(decision.code, decision.edges.length);
  }
  if (decision.overridden.length === 0) {
    return NO_GATE;
  }
  const overridden = decision.overridden;
  return {
    overridden,
    commit: () =>
      stampOverrides({
        workspaceId,
        ticketId,
        userId: request.userId,
        reason: decision.reason ?? '',
        isAutomation: request.isAutomation === true,
        edges: overridden,
      }),
  };
}

async function stampOverrides(input: {
  workspaceId: string;
  ticketId: string;
  userId: string;
  reason: string;
  isAutomation: boolean;
  edges: readonly DependencyEdge[];
}): Promise<void> {
  const at = new Date();
  try {
    await transaction(
      ['Ticket', 'TicketReferenceMapping', 'TicketSubTicketMapping', 'TicketActivity', 'Message', 'User'],
      'dependency override: stamp who passed which gate and why, then log it on both tickets; tx is not ACL-wrapped',
      db,
      async (tx) => {
        // A person's override is remembered on the link, so later stages do not ask again. An
        // automation passing a soft gate is only logged: stamping it would quietly clear the gate
        // for the next person to move the ticket.
        const data = { overriddenAt: at, overriddenBy: input.userId, overrideReason: input.reason };
        const stamped = input.isAutomation ? [] : input.edges;
        const blocksIds = stamped.filter((e) => e.kind === 'BLOCKS').map((e) => e.id);
        const childIds = stamped.filter((e) => e.kind === 'CHILD').map((e) => e.id);
        if (blocksIds.length > 0) {
          await tx.ticketReferenceMapping.updateMany({
            where: { id: { in: blocksIds }, workspaceId: input.workspaceId },
            data,
          });
        }
        if (childIds.length > 0) {
          await tx.ticketSubTicketMapping.updateMany({
            where: { id: { in: childIds }, workspaceId: input.workspaceId },
            data,
          });
        }
        const ticketIds = [
          ...new Set([input.ticketId, ...input.edges.map((edge) => edge.blockerTicketId)]),
        ];
        const tickets = await tx.ticket.findMany({
          where: { id: { in: ticketIds }, workspaceId: input.workspaceId },
          select: TICKET_SCOPE_SELECT,
        });
        // The reason is free text that may name tickets the blocker's thread cannot see, so it
        // is recorded on the dependent only.
        await recordDependencyChange(
          tx,
          { userId: input.userId, workspaceId: input.workspaceId, role: '' },
          tickets,
          input.isAutomation ? 'gate passed by automation' : 'gate overridden',
          { extra: (ticket) => (ticket.id === input.ticketId ? { reason: input.reason } : {}) },
        );
      },
      { timeout: 15_000 },
    );
  } catch (error) {
    // The stage move already committed. Losing the audit row must not fail the user's move,
    // but it must be loud, because an override is an audited action.
    logger.error('[Dependencies] Failed to record a dependency override after the move', {
      ticketId: input.ticketId,
      edgeCount: input.edges.length,
      error,
    });
  }
}

export interface DependencyGatePreviewBlocker {
  /** The edge id, so the viewer can nudge this blocker. */
  edgeId: string;
  ticketId: string;
  xyneId: string | null;
  title: string;
  boardId: string;
  stageName: string;
  assignedTo: string | null;
  eta: number | null;
  /** Name of the stage the blocker must reach; null means its completed stage. */
  needsStageName: string | null;
  strength: 'SOFT' | 'HARD';
}

export interface DependencyGatePreview {
  gated: boolean;
  /** True when at least one gating edge is hard: the move is refused, for everyone. */
  hard: boolean;
  /** Blockers the viewer can read. */
  blockers: DependencyGatePreviewBlocker[];
  /** Gating blockers the viewer cannot read. Shown as "N restricted ticket(s)", nothing more. */
  restrictedCount: number;
}

const UNGATED: DependencyGatePreview = {
  gated: false,
  hard: false,
  blockers: [],
  restrictedCount: 0,
};

/**
 * What would happen if this user moved the ticket to this stage: whether it is gated, whether
 * the gate is hard, and which blockers hold it. Read-only. Blockers the user cannot read are
 * counted, never described, so the preview cannot be used to discover hidden tickets.
 */
export async function previewDependencyGate(
  request: Pick<DependencyGateRequest, 'ticketId' | 'stageName' | 'statusV2' | 'userId'> & {
    workspaceId: string;
  },
): Promise<DependencyGatePreview> {
  return transaction(
    [...GATE_TABLES],
    'dependency gate preview: classify a hypothetical stage move and redact blockers the viewer cannot read; read-only, tx is not ACL-wrapped',
    db,
    async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: request.userId },
        select: { role: true, workspaceId: true },
      });
      if (!user || user.workspaceId !== request.workspaceId) {
        return UNGATED;
      }
      const acl = ACLFactory.getACL(
        'ticket',
        { userId: request.userId, workspaceId: request.workspaceId, role: user.role },
        tx as unknown as PrismaClient,
      );
      const readable = (await acl.getWhereClause()) as Prisma.TicketWhereInput | null;
      // The viewer must be able to read the ticket being moved, or this leaks its existence.
      const ownTicket = readable
        ? await tx.ticket.count({
            where: { AND: [{ id: request.ticketId, workspaceId: request.workspaceId }, readable] },
          })
        : 0;
      if (ownTicket === 0) {
        return UNGATED;
      }
      const gated = await evaluateGate(tx, request);
      if (!gated) {
        return UNGATED;
      }
      const edges = [...gated.evaluation.hard, ...gated.evaluation.soft];
      const hardIds = new Set(gated.evaluation.hard.map((edge) => edge.id));
      const blockerIds = [...new Set(edges.map((edge) => edge.blockerTicketId))];
      const visible = await tx.ticket.findMany({
        where: { AND: [{ id: { in: blockerIds }, workspaceId: request.workspaceId }, readable!] },
        select: { id: true, xyneId: true, title: true, boardId: true, stageName: true, assignedTo: true, eta: true },
      });
      const visibleById = new Map(visible.map((ticket) => [ticket.id, ticket]));
      const stageIds = edges.map((edge) => edge.satisfiedStageId).filter((id): id is string => id != null);
      const stages = stageIds.length
        ? await tx.stage.findMany({ where: { id: { in: stageIds } }, select: { id: true, name: true } })
        : [];
      const stageName = new Map(stages.map((stage) => [stage.id, stage.name]));
      const blockers: DependencyGatePreviewBlocker[] = [];
      let restrictedCount = 0;
      for (const edge of edges) {
        const ticket = visibleById.get(edge.blockerTicketId);
        if (!ticket) {
          restrictedCount += 1;
          continue;
        }
        blockers.push({
          edgeId: edge.id,
          ticketId: ticket.id,
          xyneId: ticket.xyneId,
          title: ticket.title,
          boardId: ticket.boardId,
          stageName: ticket.stageName,
          assignedTo: ticket.assignedTo,
          eta: ticket.eta?.getTime() ?? null,
          needsStageName: edge.satisfiedStageId ? (stageName.get(edge.satisfiedStageId) ?? null) : null,
          strength: hardIds.has(edge.id) ? 'HARD' : 'SOFT',
        });
      }
      return {
        gated: true,
        hard: hardIds.size > 0,
        blockers,
        restrictedCount,
      };
    },
    { isolationLevel: 'RepeatableRead', timeout: 15_000 },
  );
}
