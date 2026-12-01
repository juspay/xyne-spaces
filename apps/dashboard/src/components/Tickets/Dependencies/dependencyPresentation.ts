import {
  ArrowUpRight,
  CircleHelp,
  Clock,
  Lock,
  LockOpen,
  Pause,
  type LucideIcon,
} from 'lucide-react';
import type {
  BoardDependencyPolicy,
  DependencyEdgeView,
  DependencyPrimaryState,
  DependencyTicketView,
} from '../../../services/clients/dependenciesApi';
import type { DependencySnapshot, TicketDependencyView } from '../../../hooks/useDependencyState';

export type DependencyTone = 'critical' | 'warning' | 'quiet' | 'success';

export interface DependencyBadgeSpec {
  state: DependencyPrimaryState;
  label: string;
  Icon: LucideIcon;
  tone: DependencyTone;
  /** A filled lock marks a hard gate; an outlined one a soft gate. */
  filled: boolean;
  /** Accent for the card's left edge, or null for states that do not mark the card. */
  edge: 'critical' | 'warning' | null;
  aria: string;
}

export const TONE_CLASS: Record<DependencyTone, string> = {
  critical: 'border-destructive/30 bg-destructive/10 text-destructive',
  warning: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400',
  quiet: 'border-border bg-muted text-muted-foreground',
  success: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
};

export const EDGE_CLASS: Record<'critical' | 'warning', string> = {
  critical: 'border-l-2 border-l-destructive',
  warning: 'border-l-2 border-l-amber-500',
};

/** The states that need a person's attention. Only these earn the header strip. */
export const STRIP_STATES: ReadonlySet<DependencyPrimaryState> = new Set([
  'Blocked',
  'Needs review',
  'At risk',
]);

/** Restricted tickets are never described, only counted. */
export const RESTRICTED_LABEL = 'Restricted ticket';

export function isRestrictedId(ticketId: string): boolean {
  return ticketId.startsWith('restricted:');
}

/** Whether an edge is hard once board policy is applied, mirroring the server's rule. */
export function isEdgeHard(
  edge: DependencyEdgeView,
  policy: BoardDependencyPolicy | undefined,
): boolean {
  return (
    edge.strength === 'HARD' ||
    policy?.defaultStrength === 'HARD' ||
    (edge.gatedStageId !== null && (policy?.hardGateStageIds.includes(edge.gatedStageId) ?? false))
  );
}

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

export function describePrimary(
  view: TicketDependencyView | undefined,
  context: { policy?: BoardDependencyPolicy | undefined; pausedLabel?: string | undefined } = {},
): DependencyBadgeSpec | null {
  if (!view?.primary) {
    return null;
  }
  const { blockedBy, blocking } = view;
  switch (view.primary) {
    case 'Blocked': {
      const hard = blockedBy.some(edge => isEdgeHard(edge, context.policy));
      return {
        state: 'Blocked',
        label: `Blocked by ${blockedBy.length}`,
        Icon: Lock,
        tone: 'critical',
        filled: hard,
        edge: 'critical',
        aria: `${hard ? 'Hard' : 'Soft'} block: waiting on ${plural(blockedBy.length, 'ticket')}`,
      };
    }
    case 'Needs review':
      return {
        state: 'Needs review',
        label: 'Needs review',
        Icon: CircleHelp,
        tone: 'warning',
        filled: false,
        edge: 'warning',
        aria: 'Needs review: a blocking ticket was cancelled or archived',
      };
    case 'At risk':
      return {
        state: 'At risk',
        label: view.atRiskDays ? `At risk · ${view.atRiskDays}d` : 'At risk',
        Icon: Clock,
        tone: 'warning',
        filled: false,
        edge: 'warning',
        aria: `At risk: a blocking ticket is expected ${view.atRiskDays ?? 'some'} days after this ticket is due`,
      };
    case 'Paused':
      // A paused ticket is only worth a badge when dependencies are involved; otherwise the
      // stage column already says it.
      if (blockedBy.length === 0 && blocking.length === 0) {
        return null;
      }
      return {
        state: 'Paused',
        label: context.pausedLabel ?? 'Paused',
        Icon: Pause,
        tone: 'quiet',
        filled: false,
        edge: null,
        aria: `Paused${context.pausedLabel ? `: ${context.pausedLabel}` : ''}`,
      };
    case 'Gated later':
      return {
        state: 'Gated later',
        label: `Blocked later · ${blockedBy.length}`,
        Icon: Lock,
        tone: 'quiet',
        filled: false,
        edge: null,
        aria: `A later stage is gated by ${plural(blockedBy.length, 'dependency', 'dependencies')}`,
      };
    case 'Unblocked':
      return {
        state: 'Unblocked',
        label: 'Unblocked',
        Icon: LockOpen,
        tone: 'success',
        filled: false,
        edge: null,
        aria: 'Unblocked: every blocker has reached the stage this ticket was waiting for',
      };
    default:
      return null;
  }
}

export function describeBlocking(
  view: TicketDependencyView | undefined,
): { label: string; short: string; aria: string; Icon: LucideIcon } | null {
  const count = view?.blocking.length ?? 0;
  if (count === 0) {
    return null;
  }
  return {
    label: `Blocks ${count}`,
    short: String(count),
    aria: `Blocks ${plural(count, 'ticket')}`,
    Icon: ArrowUpRight,
  };
}

export function formatShortDate(value: string | number | Date | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

/** The ticket on the far side of an edge, or null when the viewer cannot read it. */
export function otherTicket(
  edge: DependencyEdgeView,
  ticketId: string,
  snapshot: DependencySnapshot,
): DependencyTicketView | null {
  const otherId = edge.blockerTicketId === ticketId ? edge.dependentTicketId : edge.blockerTicketId;
  if (isRestrictedId(otherId)) {
    return null;
  }
  return snapshot.ticketsById.get(otherId) ?? null;
}

/**
 * The single line shown in the ticket header. It names the worst state and one key fact; the
 * full list opens from it. Returns null when nothing needs attention.
 */
export function stripText(
  ticketId: string,
  view: TicketDependencyView | undefined,
  snapshot: DependencySnapshot | null,
): string | null {
  if (!view?.primary || !STRIP_STATES.has(view.primary) || !snapshot) {
    return null;
  }
  if (view.primary === 'Needs review') {
    return 'Needs review · a blocking ticket was cancelled or archived';
  }
  if (view.primary === 'At risk') {
    return `At risk · a blocker is expected ${view.atRiskDays ?? 'several'} day${view.atRiskDays === 1 ? '' : 's'} after this ticket is due`;
  }
  const blockers = view.blockedBy;
  const visible = blockers.flatMap(edge => {
    const ticket = otherTicket(edge, ticketId, snapshot);
    return ticket ? [ticket] : [];
  });
  if (blockers.length === 1) {
    const [only] = visible;
    if (!only) {
      return 'Blocked by 1 restricted ticket';
    }
    const eta = formatShortDate(only.eta);
    return [`Blocked by ${only.xyneId ?? 'a ticket'}`, only.stageName, eta ? `ETA ${eta}` : null]
      .filter(Boolean)
      .join(' · ');
  }
  const earliest = visible
    .map(ticket => (ticket.eta ? new Date(ticket.eta).getTime() : null))
    .filter((time): time is number => time !== null && Number.isFinite(time))
    .sort((a, b) => a - b)[0];
  const eta = earliest !== undefined ? formatShortDate(earliest) : null;
  return `Blocked by ${blockers.length}${eta ? ` · earliest ETA ${eta}` : ''}`;
}
