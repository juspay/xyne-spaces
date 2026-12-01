import { useEffect, useMemo, useState } from 'react';
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import {
  readDependencies,
  type DependencyBoardView,
  type DependencyEdgeView,
  type DependencyPrimaryState,
  type DependencyStageView,
  type DependencyTicketView,
} from '../services/clients/dependenciesApi';
import { useCachedQuery } from './useCachedQuery';
import { queries } from '../zero/queries';

const QUERY_ROOT = 'ticket-dependencies';

/** What a view needs to know about one ticket's dependencies. */
export interface TicketDependencyView {
  /** The most severe derived state, or null when the ticket has nothing to flag. */
  primary: DependencyPrimaryState | null;
  atRiskDays: number | undefined;
  /** Unsatisfied edges where this ticket is the one being held. */
  blockedBy: DependencyEdgeView[];
  /** Unsatisfied edges where this ticket is the blocker. */
  blocking: DependencyEdgeView[];
  /** Transitive size of the chain this ticket sits in. */
  chain: { upstream: number; downstream: number };
}

export interface DependencySnapshot {
  byTicket: ReadonlyMap<string, TicketDependencyView>;
  edgesById: ReadonlyMap<string, DependencyEdgeView>;
  ticketsById: ReadonlyMap<string, DependencyTicketView>;
  stagesById: ReadonlyMap<string, DependencyStageView>;
  boardsById: ReadonlyMap<string, DependencyBoardView>;
}

/** Fields that change a ticket's dependency state when they change. */
export interface DependencyTicketKey {
  id: string;
  stageName?: string | null | undefined;
  statusV2?: string | null | undefined;
  eta?: number | string | Date | null | undefined;
  /** Bumped by the server whenever a dependency of this ticket is added, changed or settled. */
  updatedAt?: number | string | Date | null | undefined;
}

function time(value: number | string | Date | null | undefined): number | string {
  return value === null || value === undefined ? '' : new Date(value).getTime();
}

/** Small stable hash, so a 200-ticket board does not put kilobytes into a query key. */
function hash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i += 1) {
    h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(36);
}

/** Dependencies are part of ticketing for every workspace; kept as a hook so call sites stay simple. */
export function useDependenciesEnabled(): boolean {
  return true;
}

/**
 * Dependency state for the tickets a view is showing, from one batched request. The key includes
 * each ticket's stage, status and due date, so moving a ticket re-reads the state of everything
 * in view. A blocker that moves while off screen is picked up by the interval and on focus.
 */
export function useDependencyState(tickets: readonly DependencyTicketKey[]): {
  enabled: boolean;
  snapshot: DependencySnapshot | null;
  isLoading: boolean;
} {
  const enabled = useDependenciesEnabled();
  const ids = useMemo(() => [...new Set(tickets.map(ticket => ticket.id))].sort(), [tickets]);
  const fingerprint = useMemo(
    () =>
      hash(
        tickets
          .map(
            t =>
              `${t.id}|${t.stageName ?? ''}|${t.statusV2 ?? ''}|${time(t.eta)}|${time(t.updatedAt)}`,
          )
          .sort()
          .join(','),
      ),
    [tickets],
  );

  // The tickets on the far side of a dependency may be off screen. Watching them through Zero
  // (which only ever returns tickets the viewer can read) makes a blocker moving anywhere
  // refresh this view at once, without the server syncing any dependency link.
  const [partnerIds, setPartnerIds] = useState<readonly string[]>([]);
  const [partnerRows] = useCachedQuery(queries.ticketsByIds({ ticketIds: [...partnerIds] }), {
    enabled: enabled && partnerIds.length > 0,
  });
  const partnerFingerprint = useMemo(
    () =>
      hash(
        (partnerRows ?? [])
          .map(
            t =>
              `${t.id}|${t.stageName ?? ''}|${t.statusV2 ?? ''}|${time(t.eta)}|${time(t.updatedAt)}`,
          )
          .sort()
          .join(','),
      ),
    [partnerRows],
  );

  const query = useQuery({
    queryKey: [QUERY_ROOT, 'state', hash(ids.join(',')), fingerprint, partnerFingerprint],
    queryFn: () => readDependencies(ids),
    enabled: enabled && ids.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });

  useEffect(() => {
    const data = query.data;
    if (!data) return;
    const inView = new Set(ids);
    const next = data.tickets
      .map(ticket => ticket.id)
      .filter(id => !inView.has(id))
      .sort();
    setPartnerIds(previous =>
      previous.length === next.length && previous.every((id, index) => id === next[index])
        ? previous
        : next,
    );
  }, [query.data, ids]);

  const snapshot = useMemo<DependencySnapshot | null>(() => {
    const data = query.data;
    if (!data) return null;
    const edgesById = new Map(data.edges.map(edge => [edge.id, edge]));
    const resolve = (edgeIds: readonly string[]): DependencyEdgeView[] =>
      edgeIds.flatMap(id => {
        const edge = edgesById.get(id);
        return edge ? [edge] : [];
      });
    const byTicket = new Map<string, TicketDependencyView>();
    for (const [ticketId, state] of Object.entries(data.states)) {
      if (!state) continue;
      byTicket.set(ticketId, {
        primary: state.primary,
        atRiskDays: state.atRiskDays,
        blockedBy: resolve(state.blockedBy),
        blocking: resolve(state.blocking),
        chain: state.chain ?? { upstream: 0, downstream: 0 },
      });
    }
    return {
      byTicket,
      edgesById,
      ticketsById: new Map(data.tickets.map(ticket => [ticket.id, ticket])),
      stagesById: new Map(data.stages.map(stage => [stage.id, stage])),
      boardsById: new Map(data.boards.map(board => [board.id, board])),
    };
  }, [query.data]);

  return { enabled, snapshot, isLoading: query.isLoading };
}

/** One ticket, for surfaces that render a single card (ticket detail, chat). */
export function useTicketDependencyState(ticket: DependencyTicketKey | null | undefined): {
  enabled: boolean;
  snapshot: DependencySnapshot | null;
  view: TicketDependencyView | undefined;
} {
  const list = useMemo(() => (ticket ? [ticket] : []), [ticket]);
  const { enabled, snapshot } = useDependencyState(list);
  return { enabled, snapshot, view: ticket ? snapshot?.byTicket.get(ticket.id) : undefined };
}

/** Call after any dependency write so every open view re-reads. */
export function invalidateDependencyState(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: [QUERY_ROOT] });
}

export function useInvalidateDependencyState(): () => Promise<void> {
  const queryClient = useQueryClient();
  return () => invalidateDependencyState(queryClient);
}
