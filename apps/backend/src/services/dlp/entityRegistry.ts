// The scanned columns of version 1 (DLP spec section 6.2). Adding a column to DLP means adding
// an entry here, a read and a write-back in bypassAcl/dlpServices.ts, and its enqueue points.
import type { Prisma } from '@prisma/client';
import type { DlpEntityType } from './types';

export interface DlpRegistryEntry {
  entityType: DlpEntityType;
  model: Prisma.ModelName;
  /** The column, as stored in dlp_field_state.column. */
  column: string;
  format: 'html' | 'text';
  /** Ask the DLP service for the fingerprint of the original value (form values: textHash). */
  fingerprint: boolean;
}

export const DLP_REGISTRY: Record<DlpEntityType, DlpRegistryEntry> = {
  message: { entityType: 'message', model: 'Message', column: 'content', format: 'html', fingerprint: false },
  ticket: { entityType: 'ticket', model: 'Ticket', column: 'description', format: 'html', fingerprint: false },
  ticket_title: { entityType: 'ticket_title', model: 'Ticket', column: 'title', format: 'text', fingerprint: false },
  email: { entityType: 'email', model: 'Email', column: 'body', format: 'html', fingerprint: false },
  email_subject: { entityType: 'email_subject', model: 'Email', column: 'subject', format: 'text', fingerprint: false },
  // Re-indexed through the ticket it belongs to (refreshCopies); it has no search document of its own.
  form_value: { entityType: 'form_value', model: 'FormEntityValues', column: 'textValue', format: 'text', fingerprint: true },
  // Not indexed in search at all.
  ticket_activity: { entityType: 'ticket_activity', model: 'TicketActivity', column: 'value', format: 'text', fingerprint: false },
};

/** Form value rows that are scanned: rows of these entity types that have a textValue. */
export const DLP_FORM_VALUE_ENTITY_TYPES = ['TICKET', 'SUB_TICKET', 'CHANNEL'] as const;

/** Ticket activity rows that are scanned, and the keys of `value` whose strings are scanned. */
export const DLP_ACTIVITY_TYPES = [
  'TITLE',
  'METADATA',
  'REFERENCE_TICKET',
  'MERGED',
  'UNMERGED',
  'SUBTICKET_CREATED',
  'SUBTICKET_LINKED',
  'SUBTICKET_UNLINKED',
] as const;
export const DLP_ACTIVITY_VALUE_KEYS = ['oldValue', 'newValue', 'targetTicketTitle', 'sourceTicketTitle', 'subTicketTitle'] as const;
