import type {
  DependencyBoard,
  DependencyContext,
  DependencyDate,
  DependencyStage,
  DependencyTicket,
} from './types.js';

export interface DependencyContextTicketRow {
  id: string;
  boardId: string;
  stageName: string;
  statusV2?: string | null;
  eta?: DependencyDate | null;
}

export interface DependencyContextTransitionRow {
  boardId: string;
  /** Null means a global transition that applies from any stage. */
  fromStageId: string | null;
  toStageId: string;
}

export interface DependencyContextVisitRow {
  ticketId: string;
  stageId: string;
  stageEta: DependencyDate;
}

export interface DependencyContextInput {
  tickets: readonly DependencyContextTicketRow[];
  boards: readonly DependencyBoard[];
  stages: readonly DependencyStage[];
  transitions: readonly DependencyContextTransitionRow[];
  /**
   * Open visits only (`stageLeftAt` is null). Callers should order them newest first;
   * the first visit seen for a (ticket, stage) pair is the active one.
   */
  activeVisits: readonly DependencyContextVisitRow[];
}

const key = (left: string, right: string): string => JSON.stringify([left, right]);

/**
 * Builds a DependencyContext from plain rows. Both the Prisma loader (REST, hooks) and the
 * Zero loader (mutators) feed this one function, so they can never disagree about what a
 * ticket's next stages, board stages or active stage deadline are.
 */
export function buildDependencyContext(input: DependencyContextInput): DependencyContext {
  const stagesByBoard = new Map<string, DependencyStage[]>();
  const stageByName = new Map<string, DependencyStage>();
  for (const stage of input.stages) {
    const boardStages = stagesByBoard.get(stage.boardId) ?? [];
    boardStages.push(stage);
    stagesByBoard.set(stage.boardId, boardStages);
    stageByName.set(key(stage.boardId, stage.name), stage);
  }

  const outgoing = new Map<string, string[]>();
  for (const transition of input.transitions) {
    const transitionKey = key(transition.boardId, transition.fromStageId ?? '*');
    const targets = outgoing.get(transitionKey) ?? [];
    targets.push(transition.toStageId);
    outgoing.set(transitionKey, targets);
  }

  const activeEta = new Map<string, DependencyDate>();
  for (const visit of input.activeVisits) {
    const visitKey = key(visit.ticketId, visit.stageId);
    if (!activeEta.has(visitKey)) {
      activeEta.set(visitKey, visit.stageEta);
    }
  }

  const ticketsById = new Map<string, DependencyTicket>();
  const nextStageIdsByTicket = new Map<string, readonly string[]>();
  for (const ticket of input.tickets) {
    const stage = stageByName.get(key(ticket.boardId, ticket.stageName));
    ticketsById.set(ticket.id, {
      ...ticket,
      activeStageEta: stage ? (activeEta.get(key(ticket.id, stage.id)) ?? null) : null,
    });
    nextStageIdsByTicket.set(ticket.id, [
      ...new Set([
        ...(stage ? (outgoing.get(key(ticket.boardId, stage.id)) ?? []) : []),
        ...(outgoing.get(key(ticket.boardId, '*')) ?? []),
      ]),
    ]);
  }

  return {
    ticketsById,
    boardsById: new Map(input.boards.map((board) => [board.id, board])),
    stagesByBoard,
    nextStageIdsByTicket,
  };
}
