/**
 * How canvas rows describe recent activity ("Edited Thursday by Priya N", date
 * sections, the creator's initial badge). Shared by the Canvases page and the
 * channel folder's "Add existing canvas" picker so both read the same.
 */
import { differenceInCalendarDays } from 'date-fns';
/** The activity fields these helpers read; any canvas-shaped row has them. */
interface CanvasActivity {
  lastEditedAt?: number | null | undefined;
  updatedAt?: number | null | undefined;
  createdAt: number;
}
import { getAvatarColorClassNames } from '../ui/Avatar/Avatar';

const MONTH_SECTION_FORMATTER = new Intl.DateTimeFormat(undefined, { month: 'long' });
const WEEKDAY_FORMATTER = new Intl.DateTimeFormat(undefined, { weekday: 'long' });
const SHORT_DATE_FORMATTER = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const LONG_DATE_FORMATTER = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

export const getCanvasActivityTime = (canvas: CanvasActivity): number =>
  canvas.lastEditedAt ?? canvas.updatedAt ?? canvas.createdAt;

export const getCanvasDateSection = (canvas: CanvasActivity): string => {
  const activityTime = getCanvasActivityTime(canvas);
  const activityDate = new Date(activityTime);
  const diffDays = differenceInCalendarDays(new Date(), activityDate);

  if (diffDays <= 0) return 'Today';
  if (diffDays <= 7) return 'Previous 7 days';
  if (diffDays <= 30) return 'Previous 30 days';
  return MONTH_SECTION_FORMATTER.format(activityDate);
};

const getDayDifference = (timestamp: number): number => {
  return differenceInCalendarDays(new Date(), new Date(timestamp));
};

export const formatCanvasEditedTime = (timestamp: number): string => {
  const now = Date.now();
  const diffMs = Math.max(0, now - timestamp);
  const diffMinutes = Math.floor(diffMs / 60_000);
  const diffHours = Math.floor(diffMinutes / 60);
  const diffDays = getDayDifference(timestamp);

  if (diffMinutes < 1) return 'just now';
  if (diffHours < 1) return `${diffMinutes}m ago`;
  if (diffDays <= 0) return `${diffHours}h ago`;
  if (diffDays <= 7) return WEEKDAY_FORMATTER.format(new Date(timestamp));

  const date = new Date(timestamp);
  return date.getFullYear() === new Date().getFullYear()
    ? SHORT_DATE_FORMATTER.format(date)
    : LONG_DATE_FORMATTER.format(date);
};

export const getInitials = (name: string | undefined): string => {
  const normalized = name?.trim();
  if (!normalized) return '?';
  const parts = normalized.split(/\s+/).filter(Boolean);
  const initials =
    parts.length > 1 ? `${parts[0]?.[0] ?? ''}${parts[1]?.[0] ?? ''}` : parts[0]?.[0];
  return (initials || '?').toUpperCase();
};

export const getUserBadgeClassName = (userId: string): string => {
  const colorClass = getAvatarColorClassNames(userId);
  return `${colorClass.bg} ${colorClass.text}`;
};
