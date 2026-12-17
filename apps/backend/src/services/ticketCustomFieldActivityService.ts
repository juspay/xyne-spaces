import { DatabaseClient } from '@/database/client';
import { FormFieldType, sameFormEntityValue } from '@xyne/shared';
import { UnreadableString } from '@xyne/spec';
import { customFieldActivityRows } from '@/utils/customFieldActivity';
import { asSealed, sameSealedText } from '@/utils/descriptionActivity';
import { logger } from '@/utils/logger';

const prisma = DatabaseClient.getInstance();

const formatCustomFieldValue = (value: unknown): string | null => {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) {
    const normalized = value
      .map((item) => formatCustomFieldValue(item))
      .filter((item): item is string => Boolean(item));
    return normalized.length > 0 ? normalized.join(', ') : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (value instanceof Date) {
    return value.toISOString();
  }

  const serialized = JSON.stringify(value);
  return serialized && serialized !== '{}' ? serialized : null;
};

type TicketCustomFieldActivityParams = {
  ticketId: string;
  fieldName: string;
  fieldType: FormFieldType;
  oldValue: unknown;
  newValue: unknown;
  updatedBy: string;
  timestamp?: Date;
  contextName?: string;
};

/** Records a change that is already saved, so a failure is logged and the caller's other follow-ups still run. */
export async function createTicketCustomFieldActivity(params: TicketCustomFieldActivityParams): Promise<void> {
  try {
    await writeTicketCustomFieldActivity(params);
  } catch (error) {
    logger.error('[TicketCustomFieldActivity] Custom field activity not recorded', {
      ticketId: params.ticketId,
      fieldName: params.fieldName,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function writeTicketCustomFieldActivity(params: TicketCustomFieldActivityParams): Promise<void> {
  const { ticketId, fieldName, fieldType, oldValue, newValue, updatedBy, timestamp, contextName } = params;
  const before = oldValue instanceof UnreadableString ? oldValue : formatCustomFieldValue(oldValue);
  const after = newValue instanceof UnreadableString ? newValue : formatCustomFieldValue(newValue);

  const isText = fieldType === FormFieldType.STRING;
  if (before === after || (!isText && sameFormEntityValue(oldValue, newValue))) {
    return;
  }

  // Stamp the denormalized tenant key from the owning ticket.
  const ticket = await prisma.ticket.findUnique({
    where: { id: ticketId },
    select: { workspaceId: true },
  });
  if (!ticket) {
    throw new Error(`Ticket not found for custom field activity: ${ticketId}`);
  }
  const { workspaceId } = ticket;
  if (isText && (await sameSealedText(asSealed(before), asSealed(after), workspaceId))) {
    return;
  }

  const [row] = await customFieldActivityRows(
    [{ fieldName, fieldType, oldValue: before, newValue: after, ...(contextName && { contextName }) }],
    workspaceId,
  );
  await prisma.ticketActivity.create({ data: { ticketId, workspaceId, updatedBy, timestamp, ...row } });
}
