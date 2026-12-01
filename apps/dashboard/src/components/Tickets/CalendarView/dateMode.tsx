import {
  createContext,
  useCallback,
  useContext,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import type { Ticket } from '@xyne/shared';

/** Which date places a ticket on the calendar: when it was created, or when it is due. */
export type CalendarDateMode = 'created' | 'eta';

const STORAGE_KEY = 'ticket-calendar-date-mode';

function readStoredMode(): CalendarDateMode {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'eta' ? 'eta' : 'created';
  } catch {
    // Storage blocked: the choice lasts for this view only.
    return 'created';
  }
}

/** The date a ticket sits on in the given mode, or null when it has none (no due date). */
export function ticketCalendarDate(
  ticket: Pick<Ticket, 'createdAt' | 'eta'>,
  mode: CalendarDateMode,
): number | null {
  const value = mode === 'eta' ? ticket.eta : ticket.createdAt;
  return value ? Number(value) : null;
}

const CalendarDateModeContext = createContext<CalendarDateMode>('created');

/** Default Created, so a calendar looks exactly as it did until someone switches it. */
export function useCalendarDateModeState(): [CalendarDateMode, (mode: CalendarDateMode) => void] {
  const [mode, setMode] = useState<CalendarDateMode>(readStoredMode);
  const update = useCallback((next: CalendarDateMode): void => {
    setMode(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore: the toggle still works for this session.
    }
  }, []);
  return [mode, update];
}

export const CalendarDateModeProvider = ({
  mode,
  children,
}: {
  mode: CalendarDateMode;
  children: ReactNode;
}): ReactElement => (
  <CalendarDateModeContext.Provider value={mode}>{children}</CalendarDateModeContext.Provider>
);

export function useCalendarDateMode(): CalendarDateMode {
  return useContext(CalendarDateModeContext);
}
