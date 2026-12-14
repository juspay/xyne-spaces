import { useCallback, useState } from 'react';
import { toast } from 'sonner';

/** Most tickets the dock holds at once. */
export const TICKET_DOCK_LIMIT = 3;

const DOCK_MODE_KEY = 'xyne:desk-ticket-dock';

/** A ticket open in the dock: what its window needs before the ticket itself loads. */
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

export interface TicketDock {
  /** The toolbar toggle: when on, clicking a ticket in the list docks it instead of opening it. */
  dockMode: boolean;
  setDockMode: (next: boolean) => void;
  tickets: readonly DockedTicket[];
  /** The window being worked in, and so the only one whose keyboard shortcuts are live. */
  activeId: string | null;
  openTicket: (ticket: DockedTicketRef) => void;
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
 * Desk's ticket dock: up to three tickets open in windows along the bottom of the
 * page, so an agent can work several at once without leaving the list.
 *
 * The toggle is saved per browser. The windows are not: a reload starts empty.
 */
export const useTicketDock = (): TicketDock => {
  const [dockMode, setDockModeState] = useState(readDockMode);
  const [tickets, setTickets] = useState<DockedTicket[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);

  const setDockMode = useCallback((next: boolean): void => {
    setDockModeState(next);
    try {
      localStorage.setItem(DOCK_MODE_KEY, String(next));
    } catch {
      /* ignore quota / private mode */
    }
  }, []);

  const openTicket = useCallback(
    (ticket: DockedTicketRef): void => {
      // Already docked: bring that window back up rather than opening a second copy.
      if (tickets.some(t => t.id === ticket.id)) {
        setTickets(prev =>
          prev.map(t => (t.id === ticket.id && t.minimized ? { ...t, minimized: false } : t)),
        );
        setActiveId(ticket.id);
        return;
      }
      if (tickets.length >= TICKET_DOCK_LIMIT) {
        toast.info(`You can dock up to ${TICKET_DOCK_LIMIT} tickets. Close one to open another.`);
        return;
      }
      setTickets(prev => [...prev, { ...ticket, minimized: false }]);
      setActiveId(ticket.id);
    },
    [tickets],
  );

  const closeTicket = useCallback((id: string): void => {
    setTickets(prev => prev.filter(t => t.id !== id));
    setActiveId(prev => (prev === id ? null : prev));
  }, []);

  const setMinimized = useCallback((id: string, minimized: boolean): void => {
    setTickets(prev =>
      prev.map(t => (t.id === id && t.minimized !== minimized ? { ...t, minimized } : t)),
    );
    // Minimizing a window gives up the keyboard; expanding one takes it.
    setActiveId(prev => (minimized ? (prev === id ? null : prev) : id));
  }, []);

  const activate = useCallback((id: string): void => setActiveId(id), []);
  const deactivate = useCallback((): void => setActiveId(null), []);

  return {
    dockMode,
    setDockMode,
    tickets,
    activeId,
    openTicket,
    closeTicket,
    setMinimized,
    activate,
    deactivate,
  };
};
