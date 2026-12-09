import { FormFieldType, type EtaManagementView } from '@xyne/shared';
import { format, isValid, parseISO } from 'date-fns';

import type { TicketPreview } from '@/src/features/chat/v2/paint/chatPaint.types';
import {
  formatBooleanDisplay,
  jsonToDisplayString,
  jsonToStringArray,
  stripUserPrefix,
} from '@/src/features/xyne-desks/detail/custom-fields/form-field-helpers';
import { formatETADisplay } from '@/src/screens/ticket-details/eta-display';

import {
  MESSAGE_CARD_FRAME_PADDING,
  TICKET_NUMBER_ROW_HEIGHT,
  TICKET_STUB_GAP,
  TICKET_STUB_PADDING_Y,
  TICKET_TITLE_LINE_HEIGHT,
} from '../constants/message-rows';
import { dayMonthOf, dayMonthYearOf } from './message-time';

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
export function dueDateLabel(timestamp: number | null | undefined, now: Date): string {
  const date = dateOf(timestamp);
  return date ? dayMonthYearOf(date, now) : '';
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

/** A small note under the Due row on the ticket page. */
type EtaNote = { label: string; tone: 'warning' | 'muted' };

/**
 * The ETA management notes the classic Due row badges (overdue is left to the
 * row's own red date): planning risk, marked when paused, and an incomplete
 * estimate.
 */
export function etaNotes(view: EtaManagementView | null): EtaNote[] {
  if (!view) return [];
  const notes: EtaNote[] = [];
  if (view.severity === 'PLANNING_RISK') {
    notes.push({
      label: view.isPaused ? 'Planning risk (paused)' : 'Planning risk',
      tone: 'warning',
    });
  }
  if (view.forecastStatus === 'INCOMPLETE') {
    notes.push({ label: 'Estimate incomplete', tone: 'muted' });
  }
  return notes;
}

/**
 * The classic planning-risk banner's words, when the risk is active and can be
 * acknowledged; null otherwise.
 */
export function planningRiskNotice(view: EtaManagementView | null): string | null {
  if (view?.severity !== 'PLANNING_RISK' || view.planningRiskState !== 'ACTIVE') return null;
  const stage = view.stageDeadline ? ` (${formatETADisplay(view.stageDeadline)})` : '';
  const due = view.ticketDue ? ` (${formatETADisplay(view.ticketDue)})` : '';
  const auto = view.autoEnabled
    ? 'Automatic recalculation is active for this board.'
    : 'Automatic recalculation is off for this board.';
  return `The current stage deadline${stage} is later than the ticket due date${due}. ${auto}`;
}

/** How a custom field is edited: as the classic field editor picks its sheet. */
type CustomFieldEditor = 'text' | 'number' | 'boolean' | 'single' | 'multi' | 'user' | 'date';

export function customFieldEditor(fieldType: FormFieldType): CustomFieldEditor {
  switch (fieldType) {
    case FormFieldType.BOOLEAN:
      return 'boolean';
    case FormFieldType.SINGLE_SELECT:
      return 'single';
    case FormFieldType.MULTI_SELECT:
      return 'multi';
    case FormFieldType.DATE:
      return 'date';
    case FormFieldType.USER:
      return 'user';
    case FormFieldType.NUMBER:
      return 'number';
    default:
      return 'text';
  }
}

/**
 * A custom field's value as words, as the classic field row shows it: Yes /
 * No, people by name, a list joined by commas, a date as "15 Oct"; empty
 * when unset.
 */
export function customFieldValueLabel(
  fieldType: FormFieldType,
  raw: unknown,
  nameOf: (userId: string) => string,
  now: Date,
): string {
  if (fieldType === FormFieldType.BOOLEAN) return formatBooleanDisplay(raw);
  if (fieldType === FormFieldType.USER) {
    return jsonToStringArray(raw).map(stripUserPrefix).map(nameOf).join(', ');
  }
  if (fieldType === FormFieldType.MULTI_SELECT) return jsonToStringArray(raw).join(', ');
  if (fieldType === FormFieldType.DATE) {
    const ms = customDateValue(raw);
    if (ms !== null) return dayMonthYearOf(new Date(ms), now);
  }
  return jsonToDisplayString(raw);
}

/** A date field's stored "2026-10-15" as a time; null when unset or unreadable. */
export function customDateValue(raw: unknown): number | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const parsed = parseISO(raw.trim());
  return isValid(parsed) ? parsed.getTime() : null;
}

/** What a date field stores for a picked day ("2026-10-15"); none clears it. */
export function customDateSaveValue(ms: number | null): string[] {
  return ms === null ? [] : [format(new Date(ms), 'yyyy-MM-dd')];
}
