import { createContext, useContext, useMemo, type ReactElement, type ReactNode } from 'react';
import {
  useDependencyState,
  type DependencySnapshot,
  type DependencyTicketKey,
  type TicketDependencyView,
} from '../../../hooks/useDependencyState';

interface DependencyStateValue {
  enabled: boolean;
  snapshot: DependencySnapshot | null;
}

const DependencyStateContext = createContext<DependencyStateValue | null>(null);

/**
 * Resolves dependency state once for every ticket a screen shows (a board, a list, a calendar)
 * and shares it with the cards beneath, so a 200-card board costs one request, not 200.
 */
export const DependencyStateProvider = ({
  tickets,
  children,
}: {
  tickets: readonly DependencyTicketKey[];
  children: ReactNode;
}): ReactElement => {
  const { enabled, snapshot } = useDependencyState(tickets);
  const value = useMemo(() => ({ enabled, snapshot }), [enabled, snapshot]);
  return (
    <DependencyStateContext.Provider value={value}>{children}</DependencyStateContext.Provider>
  );
};

/** The enclosing screen's shared state, or null when there is no provider (chat, search). */
export function useSharedDependencyState(): DependencyStateValue | null {
  return useContext(DependencyStateContext);
}

/** One ticket's view out of the shared state, plus the snapshot the hover card needs. */
export function useSharedDependencyView(ticketId: string): {
  provided: boolean;
  view: TicketDependencyView | undefined;
  snapshot: DependencySnapshot | null;
} {
  const shared = useContext(DependencyStateContext);
  return {
    provided: shared !== null,
    view: shared?.snapshot?.byTicket.get(ticketId),
    snapshot: shared?.snapshot ?? null,
  };
}
