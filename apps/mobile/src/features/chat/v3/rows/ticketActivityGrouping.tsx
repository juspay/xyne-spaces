import { createContext, useMemo, type ReactElement, type ReactNode } from 'react';

import type { ChatRow } from '../model/chatRow.types';

export type TicketActivityNeighbors = { previous: boolean; next: boolean };

export const NO_TICKET_ACTIVITY_NEIGHBORS: ReadonlyMap<string, TicketActivityNeighbors> = new Map();

/** Keyed by conversation id; read only by the timeline row so other rows never re-render. */
export const TicketActivityNeighborsContext = createContext(NO_TICKET_ACTIVITY_NEIGHBORS);

const isActivity = (row: ChatRow | undefined): boolean =>
  row?.type === 'message' && row.model.isTicketActivity;

/** Adjacent ticket-activity rows share one connector line (v2 `chat-thread` grouping). */
export const ticketActivityNeighbors = (
  rows: readonly ChatRow[],
): ReadonlyMap<string, TicketActivityNeighbors> => {
  const neighbors = new Map<string, TicketActivityNeighbors>();
  rows.forEach((row, index) => {
    if (row.type === 'message' && row.model.isTicketActivity) {
      neighbors.set(row.model.conversationId, {
        previous: isActivity(rows[index - 1]),
        next: isActivity(rows[index + 1]),
      });
    }
  });
  return neighbors.size === 0 ? NO_TICKET_ACTIVITY_NEIGHBORS : neighbors;
};

/** Thread lists only; v2 passes the neighbours from `chat-thread`, never from the channel. */
export function TicketActivityGrouping({
  rows,
  enabled,
  children,
}: {
  rows: readonly ChatRow[];
  enabled: boolean;
  children: ReactNode;
}): ReactElement {
  const neighbors = useMemo(
    () => (enabled ? ticketActivityNeighbors(rows) : NO_TICKET_ACTIVITY_NEIGHBORS),
    [enabled, rows],
  );
  return (
    <TicketActivityNeighborsContext.Provider value={neighbors}>
      {children}
    </TicketActivityNeighborsContext.Provider>
  );
}
