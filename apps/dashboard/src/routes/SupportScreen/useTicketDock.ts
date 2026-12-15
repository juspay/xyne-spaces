import { useCallback, useState } from 'react';

/** Most tickets the dock holds at once. */
export const TICKET_DOCK_LIMIT = 5;

const DOCK_MODE_KEY = 'xyne:desk-ticket-dock';

/** A ticket open in the dock: what its card needs before the ticket itself loads. */
export interface DockedTicket {
  /** The ticket's db id. */
  id: string;
  /** Its public id (`NY-220882`), the `:ticketId` the ticket view loads by. */
  xyneId: string;
  channelId: string;
  conversationId: string;
  title: string;
  minimized: boolean;
}

export type DockedTicketRef = Omit<DockedTicket, 'minimized'>;

/** A card to scroll into view. `seq` changes on every request, so asking twice for the same card still fires. */
export interface DockReveal {
  id: string;
  seq: number;
}

export interface TicketDock {
  /** The toolbar toggle: when on, clicking a ticket in the list docks it instead of opening it. */
  dockMode: boolean;
  setDockMode: (next: boolean) => void;
  tickets: readonly DockedTicket[];
  /** The card being worked in, and so the only one whose keyboard shortcuts are live. */
  activeId: string | null;
  /** A ticket opened while the dock was full. It waits here until one is closed for it. */
  pendingTicket: DockedTicketRef | null;
  reveal: DockReveal | null;
  openTicket: (ticket: DockedTicketRef) => void;
  /** Closes `closeId` and opens the pending ticket in the room that makes. */
  replaceWithPending: (closeId: string) => void;
  cancelPending: () => void;
  closeTicket: (id: string) => void;
  setMinimized: (id: string, minimized: boolean) => void;
  activate: (id: string) => void;
  /** Hands the keyboard back to the page: the list, or a full-page ticket. */
  deactivate: () => void;
}

const readDockMode = (): boolean => {
  try {
    return localStorage.getItem(DOCK_MODE_KEY) === 'true';
  } catch {
    return false;
  }
};

/**
 * Desk's ticket dock: up to five tickets open as cards along the bottom of the
 * page, so an agent can work several at once without leaving the list.
 *
 * The toggle is saved per browser. The cards are not: a reload starts empty.
 */
export const useTicketDock = (): TicketDock => {
  const [dockMode, setDockModeState] = useState(readDockMode);
  const [tickets, setTickets] = useState<DockedTicket[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [pendingTicket, setPendingTicket] = useState<DockedTicketRef | null>(null);
  const [reveal, setReveal] = useState<DockReveal | null>(null);

  const setDockMode = useCallback((next: boolean): void => {
    setDockModeState(next);
    try {
      localStorage.setItem(DOCK_MODE_KEY, String(next));
    } catch {
      /* ignore quota / private mode */
    }
  }, []);

  const requestReveal = useCallback((id: string): void => {
    setReveal(prev => ({ id, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  const openTicket = useCallback(
    (ticket: DockedTicketRef): void => {
      // Already docked: bring that card back up rather than opening a second copy.
      if (tickets.some(t => t.id === ticket.id)) {
        setTickets(prev =>
          prev.map(t => (t.id === ticket.id && t.minimized ? { ...t, minimized: false } : t)),
        );
        setActiveId(ticket.id);
        requestReveal(ticket.id);
        return;
      }
      // Full: ask which one to close, rather than dropping the click or closing one unasked.
      if (tickets.length >= TICKET_DOCK_LIMIT) {
        setPendingTicket(ticket);
        return;
      }
      setTickets(prev => [...prev, { ...ticket, minimized: false }]);
      setActiveId(ticket.id);
      requestReveal(ticket.id);
    },
    [tickets, requestReveal],
  );

  const replaceWithPending = useCallback(
    (closeId: string): void => {
      if (!pendingTicket) {
        return;
      }
      const next = pendingTicket;
      setTickets(prev => [...prev.filter(t => t.id !== closeId), { ...next, minimized: false }]);
      setActiveId(next.id);
      setPendingTicket(null);
      requestReveal(next.id);
    },
    [pendingTicket, requestReveal],
  );

  const cancelPending = useCallback((): void => setPendingTicket(null), []);

  const closeTicket = useCallback((id: string): void => {
    setTickets(prev => prev.filter(t => t.id !== id));
    setActiveId(prev => (prev === id ? null : prev));
  }, []);

  const setMinimized = useCallback(
    (id: string, minimized: boolean): void => {
      setTickets(prev =>
        prev.map(t => (t.id === id && t.minimized !== minimized ? { ...t, minimized } : t)),
      );
      // Minimizing a card gives up the keyboard; expanding one takes it.
      setActiveId(prev => (minimized ? (prev === id ? null : prev) : id));
      if (!minimized) {
        requestReveal(id);
      }
    },
    [requestReveal],
  );

  const activate = useCallback((id: string): void => setActiveId(id), []);
  const deactivate = useCallback((): void => setActiveId(null), []);

  return {
    dockMode,
    setDockMode,
    tickets,
    activeId,
    pendingTicket,
    reveal,
    openTicket,
    replaceWithPending,
    cancelPending,
    closeTicket,
    setMinimized,
    activate,
    deactivate,
  };
};
