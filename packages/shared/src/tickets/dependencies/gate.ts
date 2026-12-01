import { z } from 'zod';
import type {
  BoardDependencyPolicy,
  DependencyContext,
  DependencyDate,
  DependencyEdge,
  DependencyStage,
  DependencyTicket,
} from './types.js';
import { blockerReadyDate, dependencyGate, dependencyPolicy } from './index.js';

export const DEPENDENCY_GATE_SOFT = 'DEPENDENCY_GATE_SOFT';
export const DEPENDENCY_GATE_HARD = 'DEPENDENCY_GATE_HARD';
export type DependencyGateCode = typeof DEPENDENCY_GATE_SOFT | typeof DEPENDENCY_GATE_HARD;

/** The reason a user (or an automation) gives for moving through a gate. */
export const dependencyOverrideSchema = z
  .object({ reason: z.string().trim().min(1).max(500) })
  .strict();
export type DependencyOverrideInput = z.infer<typeof dependencyOverrideSchema>;

/** A board's dependency policy as stored at `Board.metadata.dependencyPolicy`. */
export const boardDependencyPolicySchema = z
  .object({
    defaultStrength: z.enum(['SOFT', 'HARD']),
    hardGateStageIds: z.array(z.string().min(1)).max(200),
    automationOnSoftGate: z.enum(['PROCEED', 'STOP']),
  })
  .strict();

/** Reason stamped when an automation passes a soft gate under policy PROCEED. */
export const AUTOMATION_OVERRIDE_REASON = 'automation';

export interface DependencyStageRequest {
  stageName?: string | null | undefined;
  statusV2?: string | null | undefined;
}

const TERMINAL_STATUSES = new Set(['COMPLETED', 'CANCELLED']);

/**
 * Resolves the stage a write is trying to enter, or null when the write does not change
 * the stage. A status-only move to COMPLETED/CANCELLED counts as entering the board's first
 * stage with that status, so a terminal gate cannot be bypassed by editing the status alone.
 */
export function resolveGateTargetStage(
  ticket: DependencyTicket,
  context: DependencyContext,
  request: DependencyStageRequest,
): DependencyStage | null {
  const stages = [...(context.stagesByBoard.get(ticket.boardId) ?? [])].sort(
    (a, b) => a.sequenceNumber - b.sequenceNumber || a.id.localeCompare(b.id),
  );
  if (request.stageName != null && request.stageName !== ticket.stageName) {
    return stages.find((stage) => stage.name === request.stageName) ?? null;
  }
  const status = request.statusV2;
  if (
    request.stageName == null &&
    status != null &&
    TERMINAL_STATUSES.has(status) &&
    status !== ticket.statusV2
  ) {
    return stages.find((stage) => stage.defaultTicketStatusV2 === status) ?? null;
  }
  return null;
}

export interface DependencyGateEvaluation {
  target: DependencyStage | null;
  hard: DependencyEdge[];
  soft: DependencyEdge[];
  policy: BoardDependencyPolicy;
}

/** Pure: which unsatisfied edges lock the stage this write is entering. */
export function evaluateDependencyGate(
  ticket: DependencyTicket,
  request: DependencyStageRequest,
  edges: readonly DependencyEdge[],
  context: DependencyContext,
): DependencyGateEvaluation {
  const board = context.boardsById.get(ticket.boardId);
  const policy = dependencyPolicy(board?.metadata);
  const target = resolveGateTargetStage(ticket, context, request);
  if (!target) {
    return { target: null, hard: [], soft: [], policy };
  }
  const { hard, soft } = dependencyGate(ticket, target.id, edges, context);
  return { target, hard, soft, policy };
}

export interface DependencyGateDecisionInput {
  hard: readonly DependencyEdge[];
  soft: readonly DependencyEdge[];
  policy: BoardDependencyPolicy;
  isAutomation: boolean;
  override?: DependencyOverrideInput | null | undefined;
}

export type DependencyGateDecision =
  | { allowed: true; overridden: DependencyEdge[]; reason: string | null }
  | { allowed: false; code: DependencyGateCode; edges: DependencyEdge[] };

/**
 * Pure policy: what happens to a move that is gated by unsatisfied edges.
 * Hard gates refuse the move for everyone, admins included: the way past one is to remove or
 * soften the dependency itself. Soft gates need a reason,
 * except that an automation passes them when board policy is PROCEED (the default).
 */
export function decideDependencyGate(input: DependencyGateDecisionInput): DependencyGateDecision {
  const { hard, soft, policy, isAutomation, override } = input;
  if (hard.length === 0 && soft.length === 0) {
    return { allowed: true, overridden: [], reason: null };
  }
  if (hard.length > 0) {
    return { allowed: false, code: DEPENDENCY_GATE_HARD, edges: [...hard, ...soft] };
  }
  if (override) {
    return { allowed: true, overridden: [...soft], reason: override.reason };
  }
  if (isAutomation && policy.automationOnSoftGate === 'PROCEED') {
    return { allowed: true, overridden: [...soft], reason: AUTOMATION_OVERRIDE_REASON };
  }
  return { allowed: false, code: DEPENDENCY_GATE_SOFT, edges: [...soft] };
}

/** Error text carried through Zero mutator failures, which can only transport a message. */
export function dependencyGateErrorMessage(code: DependencyGateCode, edgeCount: number): string {
  const noun = edgeCount === 1 ? 'dependency gates' : 'dependencies gate';
  return `${code}: ${edgeCount} unsatisfied ${noun} this stage`;
}

export function parseDependencyGateErrorMessage(
  message: string | null | undefined,
): { code: DependencyGateCode; count: number } | null {
  const match = /(DEPENDENCY_GATE_(?:SOFT|HARD)): (\d+)/.exec(message ?? '');
  return match ? { code: match[1] as DependencyGateCode, count: Number(match[2]) } : null;
}

const DAY_MS = 86_400_000;

function toMs(value: DependencyDate | null | undefined): number | null {
  if (value == null) {
    return null;
  }
  const time =
    value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

/**
 * Whole days by which the latest blocker is expected to finish after this ticket's own ETA,
 * across unsatisfied incoming edges. 0 means not at risk. Unlike `deriveDependencyState`, this
 * ignores state precedence, so the at-risk watcher can compare it before and after a change.
 */
export function dependencyLatenessDays(
  ticket: DependencyTicket,
  edges: readonly DependencyEdge[],
  context: DependencyContext,
): number {
  const eta = toMs(ticket.eta);
  if (eta == null) {
    return 0;
  }
  let late = 0;
  for (const edge of edges) {
    if (edge.dependentTicketId !== ticket.id || edge.satisfiedAt != null) {
      continue;
    }
    const ready = blockerReadyDate(edge, context);
    if (ready != null && ready - eta > late) {
      late = ready - eta;
    }
  }
  return late > 0 ? Math.ceil(late / DAY_MS) : 0;
}
