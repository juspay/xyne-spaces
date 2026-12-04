import type { TicketPreview } from '@/src/features/chat/v2/paint/chatPaint.types';

import {
  MESSAGE_CARD_FRAME_PADDING,
  TICKET_NUMBER_ROW_HEIGHT,
  TICKET_STUB_GAP,
  TICKET_STUB_PADDING_Y,
  TICKET_TITLE_LINE_HEIGHT,
} from '../constants';
import { dayMonthOf } from './message-time';

/** Figma "Ticket / Status": Todo dashed, In progress half full, Done full, Blocked red ring. */
export type TicketStatusGlyph = 'todo' | 'inProgress' | 'done' | 'blocked';

/** Figma "Ticket / Priority": three rising bars, `lit` of them dark; urgent lights all three red. */
export type TicketPriorityMark = { label: string; lit: 1 | 2 | 3; isUrgent: boolean };

type TicketCardModel = {
  number: string;
  title: string;
  status: { label: string; glyph: TicketStatusGlyph };
  priority: TicketPriorityMark | null;
  /**
   * The ticket's ETA as "15 Oct"; null when it has none. The card does not
   * draw it (Widgets "Late: shows only in the details"); only a screen reader
   * hears it.
   */
  dueLabel: string | null;
};

/** What the ticket's own record adds to the paint row's preview. */
type TicketRecordFacts = {
  statusV2?: string | null | undefined;
  eta?: number | null | undefined;
};

const STATUS_GLYPH: Readonly<Record<string, TicketStatusGlyph>> = {
  TODO: 'todo',
  STARTED: 'inProgress',
  COMPLETED: 'done',
  PAUSED: 'blocked',
  CANCELLED: 'blocked',
};

const PRIORITY_MARK: Readonly<Record<string, TicketPriorityMark>> = {
  LOW: { label: 'Low', lit: 1, isUrgent: false },
  MEDIUM: { label: 'Medium', lit: 2, isUrgent: false },
  HIGH: { label: 'High', lit: 3, isUrgent: false },
  CRITICAL: { label: 'Urgent', lit: 3, isUrgent: true },
};

/** The status mark for a ticket's stage; an unknown one reads as to-do. */
export function ticketStatusGlyph(statusV2: string | null | undefined): TicketStatusGlyph {
  return STATUS_GLYPH[(statusV2 ?? '').toUpperCase()] ?? 'todo';
}

/** The priority bars for a ticket's priority; null for none or an unknown one. */
export function ticketPriorityMark(priority: string | null | undefined): TicketPriorityMark | null {
  return PRIORITY_MARK[priority ?? ''] ?? null;
}

/** Timestamps below this are seconds, not milliseconds (it is 2001 in ms, 33658 in s). */
const SECONDS_CUTOFF = 1e12;

function dateOf(timestamp: number | null | undefined): Date | null {
  if (!timestamp || !Number.isFinite(timestamp) || timestamp <= 0) return null;
  return new Date(timestamp < SECONDS_CUTOFF ? timestamp * 1000 : timestamp);
}

/** "15 Oct", in the device's zone; empty for a missing or non-positive time. */
export function dayMonthLabel(timestamp: number | null | undefined): string {
  const date = dateOf(timestamp);
  return date ? dayMonthOf(date) : '';
}

/** A due date: "15 Oct" this year, "15 Oct 2027" in another; empty for none. */
export function dueDateLabel(timestamp: number | null | undefined, now = new Date()): string {
  const date = dateOf(timestamp);
  if (!date) return '';
  const dayMonth = dayMonthOf(date);
  return date.getFullYear() === now.getFullYear() ? dayMonth : `${dayMonth} ${date.getFullYear()}`;
}

/**
 * The card's words and marks from the paint row's ticket preview and, when
 * the conversation carries it, the ticket record (status stage and ETA). An
 * unknown status reads as to-do; an unknown priority is left off, which is
 * the Widgets "nothing set yet" state.
 */
export function ticketCardModel(
  preview: TicketPreview,
  record: TicketRecordFacts | null,
): TicketCardModel {
  const dueLabel = dayMonthLabel(record?.eta);
  return {
    number: preview.ticketId,
    title: preview.title,
    status: { label: preview.statusLabel, glyph: ticketStatusGlyph(record?.statusV2) },
    priority: ticketPriorityMark(preview.priority),
    dueLabel: dueLabel || null,
  };
}

/**
 * The screen reader's reading of the card, in the order it is drawn (number,
 * title, then the marks), and the ETA the card leaves to the details.
 */
export function ticketCardLabel(model: TicketCardModel, assigneeName: string | null): string {
  return [
    `Ticket ${model.number}`,
    model.title,
    model.status.label,
    model.priority ? `${model.priority.label} priority` : undefined,
    assigneeName ? `assigned to ${assigneeName}` : 'unassigned',
    model.dueLabel ? `due ${model.dueLabel}` : undefined,
  ]
    .filter(Boolean)
    .join(', ');
}

/**
 * The card's height (Widgets "Ticket · number first": 76). The title is one
 * line however long it is, so every ticket card is this tall.
 */
export const TICKET_CARD_HEIGHT =
  (MESSAGE_CARD_FRAME_PADDING + TICKET_STUB_PADDING_Y) * 2 +
  TICKET_NUMBER_ROW_HEIGHT +
  TICKET_STUB_GAP +
  TICKET_TITLE_LINE_HEIGHT;
