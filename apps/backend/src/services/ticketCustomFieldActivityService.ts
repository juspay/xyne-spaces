import type { Prisma } from '@prisma/client';
import { ActivityType, FormFieldType, sameFormEntityValue } from '@xyne/shared';
import { UnreadableString, customFieldActivityTemplate, derive } from '@xyne/spec';
import { DatabaseClient } from '@/database/client';
import { readFacts } from '@/database/readFacts';
import { composeSafe } from '@/services/encryption/sealedBuilder';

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

/** The custom field's type when the caller knows it: a STRING field's change is sealed. */
type CustomFieldChange = {
  fieldName: string;
  oldValue: unknown;
  newValue: unknown;
  fieldType?: string | null;
  contextName?: string;
  isAutomation?: boolean;
  isAiClassification?: boolean;
};

/** A STRING custom field's text as a sealed value, or null when there is none. */
const sealedText = (value: unknown): UnreadableString | null => {
  if (value instanceof UnreadableString) return value;
  const text = formatCustomFieldValue(value);
  return text === null ? null : UnreadableString.make(text);
};

/**
 * The activity row for a custom field's change, or null when nothing changed. A STRING field's
 * text is sealed (form_entity_values.textValue), so its change is a CUSTOM_FIELD_TEXT row whose
 * whole value is built by compose and encrypted once (customFieldActivityTemplate), the way a
 * DESCRIPTION row is; whether it changed is decided on the two texts' digests. Every other field
 * keeps its plain METADATA row.
 */
export async function customFieldActivityRow(
  change: CustomFieldChange,
  workspaceId: string,
): Promise<{ activityType: ActivityType; value: Prisma.InputJsonValue | UnreadableString } | null> {
  const { fieldName, oldValue, newValue, contextName, isAutomation, isAiClassification } = change;
  if (change.fieldType === FormFieldType.STRING || oldValue instanceof UnreadableString || newValue instanceof UnreadableString) {
    const sealedBefore = sealedText(oldValue);
    const sealedAfter = sealedText(newValue);
    // A blank text counts as none (the plain path trims), decided on facts.
    const [a, b] = await readFacts(
      'FormEntityValues',
      [{ textValue: sealedBefore }, { textValue: sealedAfter }],
      { textValue: { textIsEmpty: derive.textIsEmpty, textDigest: derive.textDigest } },
      workspaceId,
    );
    const before = a.textValue?.textIsEmpty === false ? sealedBefore : null;
    const after = b.textValue?.textIsEmpty === false ? sealedAfter : null;
    if (before === null && after === null) return null;
    if (before !== null && after !== null && a.textValue?.textDigest === b.textValue?.textDigest) return null;
    const result = await composeSafe(
      {
        template: customFieldActivityTemplate,
        inputs: { fieldName, oldValue: before, newValue: after, contextName, isAutomation, isAiClassification },
      },
      { workspaceId },
    );
    return result.unchanged ? null : { activityType: ActivityType.CUSTOM_FIELD_TEXT, value: result.value };
  }

  const normalizedOldValue = formatCustomFieldValue(oldValue);
  const normalizedNewValue = formatCustomFieldValue(newValue);
  if (normalizedOldValue === normalizedNewValue || sameFormEntityValue(oldValue, newValue)) {
    return null;
  }
  return {
    activityType: ActivityType.METADATA,
    value: {
      field: 'customField',
      fieldName,
      oldValue: normalizedOldValue,
      newValue: normalizedNewValue,
      ...(contextName && { contextName }),
      ...(isAutomation && { isAutomation: true }),
      ...(isAiClassification && { isAiClassification: true }),
    },
  };
}

export async function createTicketCustomFieldActivity(params: CustomFieldChange & {
  ticketId: string;
  updatedBy: string;
  timestamp?: Date;
}): Promise<void> {
  const { ticketId, updatedBy, timestamp } = params;

  // Stamp the denormalized tenant key from the owning ticket.
  const ticket = await prisma.ticket.findUnique({
    where: { id: ticketId },
    select: { workspaceId: true },
  });
  if (!ticket) {
    throw new Error(`Ticket not found for custom field activity: ${ticketId}`);
  }

  const row = await customFieldActivityRow(params, ticket.workspaceId);
  if (!row) return;

  await prisma.ticketActivity.create({
    data: {
      ticketId,
      workspaceId: ticket.workspaceId,
      updatedBy,
      timestamp,
      ...row,
    },
  });
}
