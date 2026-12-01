import type { CalendarViewMode } from '../CalendarView/types';
import type { CalendarDateMode } from '../dateMode';

export interface CalendarToolbarProps {
  currentDate: Date;
  viewMode: CalendarViewMode;
  onViewModeChange: (mode: CalendarViewMode) => void;
  onNavigate: (direction: 'prev' | 'next' | 'today') => void;
  /** Which date places a ticket: created or due. Omit both to hide the toggle. */
  dateMode?: CalendarDateMode;
  onDateModeChange?: (mode: CalendarDateMode) => void;
}
