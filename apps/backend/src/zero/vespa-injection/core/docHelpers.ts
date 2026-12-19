import { TicketStatus, TicketStatusV2 } from '@xyne/shared';
import type { VespaSchema } from '@/vespa/src/types';
import { NAMESPACE } from '@/vespa/vespaConfig';

/*
 * The pure helpers the document builders share: no database, so the orchestrator's shapers can use them in the
 * indexing network.
 */

export const getRef = (schema: VespaSchema, docId: string) => `id:${NAMESPACE}:${schema}::${docId}`
// One-hot of the doc's channel, matched against user-doc channelWeights by the `personalized` rank profile.
export const channelWeightedSetFor = (channelId: string | null | undefined) =>
  channelId ? { [`channel:${channelId}`]: 1 } : undefined;

/**
 * Convert timestamp to number (Unix timestamp in milliseconds)
 * Handles both string dates and number timestamps
 */
export const toTimestamp = (timestamp: Date | string | number | null | undefined): number => {
  if (!timestamp) return 0;
  return typeof timestamp === 'number' ? timestamp : new Date(timestamp).getTime();
}
export const toDateString = (date: Date | string | number | null | undefined): string => {
  if (!date) return '';

  const d = typeof date === 'object' && date instanceof Date
    ? date
    : new Date(date);

  if (isNaN(d.getTime())) return '';

  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0'); // Months are 0-indexed
  const year = d.getFullYear();

  return `${day}/${month}/${year}`;
};

/**
 * Map old TicketStatus to new TicketStatusV2
 * Used for backward compatibility during migration
 */
export const mapStatusToStatusV2 = (status: TicketStatus): TicketStatusV2 => {
  const mapping: Record<TicketStatus, TicketStatusV2> = {
    [TicketStatus.NEW]: TicketStatusV2.TODO,
    [TicketStatus.IN_PROGRESS]: TicketStatusV2.STARTED,
    [TicketStatus.WAIT_FOR_APPROVAL]: TicketStatusV2.PAUSED,
    [TicketStatus.REJECTED]: TicketStatusV2.CANCELLED,
    [TicketStatus.RESOLVED]: TicketStatusV2.COMPLETED,
  };
  return mapping[status] || TicketStatusV2.TODO;
}
