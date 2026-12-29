import { Prisma } from '@prisma/client';
import { resolveWorkspaceIdFromModel } from '@/database/tenant/workspace-utils';
import {
  resolveParentOption,
  isFieldActive,
  FormContextType,
  FormEntityType,
  FormFieldType,
  assertFormFieldType,
} from '@xyne/shared';
import { derive, UnreadableString } from '@xyne/spec';
import { DatabaseClient } from '@/database/client';
import { resolveFieldDefinitionsByIds, resolveFormFieldDefinitionsForForm } from '@/utils/fieldDefinition';
import {
  findFormEntityValueKeys,
  findFormEntityValues,
  upsertFormEntityValue,
  type FormEntityValueRecord,
  type StoredFormValue,
} from '@/database/repositories/formEntityValueRepository';
import { deriveFactsFor } from '@/services/encryption/facts';
import { createTicketCustomFieldActivity } from '@/services/ticketCustomFieldActivityService';
import { normalizeCustomFieldValue } from '@/apps/controllers/ticketController.helpers';
import { splitJsonTexts } from '@/utils/jsonTexts';
import { logger } from '@/utils/logger';
import { vespaQueue } from '@/queues/vespaQueue';
import { mailSchema, ticketSchema } from '@/vespa/src/types';
import { buildKanbanCountsSnapshot, withFormFieldValues } from '@/services/tickets/kanbanCountsSnapshotService';
import { websocketService } from '@/services/websocketService';
import { emitEventToChannelApps } from '@/apps/core/eventSubscriptionUtils';
import { AppEventType, type AdditionalFormFieldUpdatedPayload, type BaseAppEvent } from '@/apps/types';
import { sameStoredValue } from '@/utils/formEntityValueHash';
import { sealedFieldText, toEventFieldValue } from '@/utils/formEntityValueText';
import { emitTicketUpdated, type FormFieldChange, type FormFieldChanges } from '@/automations/triggers/ticket-updated.trigger';

/**
 * Shared ticket custom-field (form field) engine.
 *
 * Previously these helpers lived as module-local functions inside
 * `apps/controllers/ticketController.ts`. They were extracted here so BOTH the
 * apps ticket controller and the main `controllers/ticketController.ts` update
 * path can persist ticket custom fields through a single source of truth —
 * keeping normalization, USER-reference validation, version slicing, the
 * `form_entity_values` unique-key upsert, and activity logging consistent
 * across every write path.
 */

const prismaClient = DatabaseClient.getInstance();

export type CustomFieldWritePayload = {
  formId: string;
  contextId: string;
  fieldValues: Array<{
    fieldName: string;
    fieldId: string;
    fieldValue: string;
    /** A text (STRING) field's value from `textFields`, or a history import's, is an UnreadableString with its textHash. */
    value: Prisma.InputJsonValue | UnreadableString;
    textHash?: string;
  }>;
};

/**
 * A sealed form value from an app: a text field keeps it sealed with its textHash; any other
 * field reads only `short` (at most 20 characters, or without spaces: an option, id or date).
 */
export class SealedFormValue {
  constructor(
    readonly sealed: UnreadableString,
    readonly textHash: string | null,
    readonly short: string | string[] | null,
  ) {}
}

/**
 * Resolves each field's latest saved value on a ticket (as a plain string) — used to check
 * whether a branch-scoped field's parent currently holds the value that field belongs to.
 */
export const resolveSavedParentValues = async (params: {
  ticketId: string;
  fieldIds: string[];
  contextId?: string;
}): Promise<Map<string, string>> => {
  const { ticketId, fieldIds, contextId } = params;
  if (fieldIds.length === 0) return new Map();

  const rows = await findFormEntityValues(prismaClient, {
    where: {
      entityId: ticketId,
      entityType: 'TICKET',
      fieldId: { in: fieldIds },
      ...(contextId && { contextId }),
    },
    orderBy: [{ version: 'desc' }, { updatedAt: 'desc' }],
    distinct: ['fieldId'],
  });

  const result = new Map<string, string>();
  for (const row of rows) {
    const raw = row.value;
    if (typeof raw === 'string') result.set(row.fieldId, raw);
  }
  return result;
};

/**
 * Ensure every user id referenced by a USER-type field belongs to the given
 * workspace. Throws with a descriptive error listing the offending ids.
 */
export const validateUserCustomFieldReferences = async (
  fieldValues: Array<{
    fieldName: string;
    fieldType: string;
    value: Prisma.InputJsonValue;
  }>,
  workspaceId: string,
): Promise<void> => {
  const userFieldEntries = fieldValues.filter(fieldValue => fieldValue.fieldType === FormFieldType.USER);
  if (userFieldEntries.length === 0) return;

  const userIds = Array.from(
    new Set(
      userFieldEntries.flatMap(fieldValue =>
        Array.isArray(fieldValue.value)
          ? fieldValue.value
          : [fieldValue.value],
      ).filter((value): value is string => typeof value === 'string' && value.trim().length > 0),
    ),
  );

  if (userIds.length === 0) return;

  const users = await prismaClient.user.findMany({
    where: {
      id: { in: userIds },
      workspaceId,
    },
    select: { id: true },
  });
  const validUserIds = new Set(users.map(user => user.id));

  for (const fieldValue of userFieldEntries) {
    const referencedUserIds = (
      Array.isArray(fieldValue.value)
        ? fieldValue.value
        : [fieldValue.value]
    ).filter((value): value is string => typeof value === 'string' && value.trim().length > 0);

    const invalidUserIds = referencedUserIds.filter(userId => !validUserIds.has(userId));
    if (invalidUserIds.length > 0) {
      throw new Error(
        `Field "${fieldValue.fieldName}" contains invalid user ID${invalidUserIds.length > 1 ? 's' : ''}: ${invalidUserIds.join(', ')}`,
      );
    }
  }
};

/**
 * Resolve + normalize the board's form fields for a full write. Throws on the
 * first problem (unknown field, missing required field, invalid value). Best
 * suited to create flows where the whole form is submitted at once.
 */
export const buildCustomFieldWritePayload = async (
  boardId: string,
  workspaceId: string,
  dynamicFields: Record<string, unknown> | undefined,
  options?: { requireAllRequiredFields?: boolean; ticketId?: string; textFields?: UnreadableString },
): Promise<CustomFieldWritePayload | undefined> => {
  const normalizedInput = dynamicFields ?? {};
  const requireAllRequiredFields = options?.requireAllRequiredFields ?? true;
  const ticketId = options?.ticketId;
  const formMapping = await prismaClient.formContextMapping.findFirst({
    where: {
      contextId: boardId,
      contextType: FormContextType.BOARD,
      entityType: FormEntityType.TICKET,
    },
    select: { formId: true },
  });

  if (!formMapping) {
    if (Object.keys(normalizedInput).length > 0) {
      throw new Error(`No form configured for board ${boardId}`);
    }
    return undefined;
  }

  const formFields = await resolveFormFieldDefinitionsForForm(prismaClient, formMapping.formId);
  const texts = options?.textFields
    ? await splitTextFields(options.textFields, formFields, workspaceId)
    : new Map<string, { value: UnreadableString; textHash: string }>();

  const fieldByName = new Map(formFields.map(field => [field.fieldName, field]));
  const unknownFields = Object.keys(normalizedInput).filter(fieldName => !fieldByName.has(fieldName));
  if (unknownFields.length > 0) {
    throw new Error(`Unknown custom fields for board ${boardId}: ${unknownFields.join(', ')}`);
  }

  // Parent ids of every branch-scoped field, so we can resolve each parent's effective value
  // (this batch's value, else the latest saved one) before checking which fields are active.
  const branchParentIds = Array.from(
    new Set(
      formFields
        .filter(field => field.parentOptionId)
        .map(field => resolveParentOption(formFields, field.parentOptionId!)?.parentField.id)
        .filter((id): id is string => !!id),
    ),
  );
  const savedParentValueByFieldId = ticketId
    ? await resolveSavedParentValues({ ticketId, fieldIds: branchParentIds, contextId: boardId })
    : new Map<string, string>();

  const resolveParentEffectiveValue = (parentFieldId: string): string | null => {
    const parentField = formFields.find(f => f.id === parentFieldId);
    if (parentField && Object.prototype.hasOwnProperty.call(normalizedInput, parentField.fieldName)) {
      const parentRaw = normalizedInput[parentField.fieldName];
      return typeof parentRaw === 'string' ? parentRaw.trim() : null;
    }
    return savedParentValueByFieldId.get(parentFieldId) ?? null;
  };

  // Shared helper so an orphaned branch reference fails closed here too, not just elsewhere.
  const isFieldCurrentlyActive = (field: (typeof formFields)[number]): boolean =>
    isFieldActive(field, formFields, resolveParentEffectiveValue);

  if (requireAllRequiredFields) {
    const requiredFields = formFields
      .filter(field => !field.isOptional)
      .filter(isFieldCurrentlyActive)
      .map(field => field.fieldName)
      .filter(fieldName => !texts.has(fieldName))
      .filter(fieldName => normalizedInput[fieldName] === undefined || normalizedInput[fieldName] === null);

    if (requiredFields.length > 0) {
      throw new Error(`Missing required custom fields: ${requiredFields.join(', ')}`);
    }
  }

  const plainEntries = Object.entries(normalizedInput).filter(([fieldName]) => !texts.has(fieldName));
  const fieldValues: CustomFieldWritePayload['fieldValues'] = plainEntries.map(([fieldName, rawValue]) => {
    const field = fieldByName.get(fieldName);
    if (!field) {
      throw new Error(`Unknown custom field: ${fieldName}`);
    }

    if (!isFieldCurrentlyActive(field)) {
      throw new Error(
        `Field "${field.fieldName}" is not applicable for the currently selected value of its parent field`,
      );
    }

    const normalized = normalizeCustomFieldValue(field, rawValue);
    return {
      fieldName,
      fieldId: field.id,
      fieldValue: normalized.fieldValue,
      value: normalized.value,
    };
  });

  await validateUserCustomFieldReferences(
    fieldValues.map(fieldValue => {
      const field = fieldByName.get(fieldValue.fieldName);
      return {
        fieldName: fieldValue.fieldName,
        fieldType: field?.fieldType ?? '',
        value: fieldValue.value,
      };
    }),
    workspaceId,
  );

  for (const [fieldName, text] of texts) {
    const field = fieldByName.get(fieldName)!;
    if (!isFieldCurrentlyActive(field)) {
      throw new Error(
        `Field "${field.fieldName}" is not applicable for the currently selected value of its parent field`,
      );
    }
    fieldValues.push({ fieldName, fieldId: field.id, fieldValue: '', ...text });
  }

  return {
    formId: formMapping.formId,
    contextId: boardId,
    fieldValues,
  };
};

/** The board's ticket form fields, by name; empty when it has no form. */
const boardFields = async (boardId: string) => {
  const formMapping = await prismaClient.formContextMapping.findFirst({
    where: { contextId: boardId, contextType: FormContextType.BOARD, entityType: FormEntityType.TICKET },
    select: { formId: true },
  });
  if (!formMapping) return [];
  return resolveFormFieldDefinitionsForForm(prismaClient, formMapping.formId);
};

/**
 * The board's fields whose value is read in part: a choice, number, date or user field. A text field, and a
 * name the board doesn't have, is read only as a hash.
 */
export const readableFieldNames = async (boardId: string): Promise<Set<string>> =>
  new Set((await boardFields(boardId)).filter(field => field.fieldType !== FormFieldType.STRING).map(field => field.fieldName));

/**
 * An app's sealed custom fields (the whole object as one sealed JSON string) as
 * buildPartialCustomFieldWritePayload takes them: split by the board's field names, each with its
 * facts. A field the object doesn't hold is left out.
 */
export const readSealedFormFields = async (
  input: UnreadableString,
  boardId: string,
  workspaceId: string,
): Promise<Record<string, unknown>> => {
  const fields = await boardFields(boardId);
  const names = fields.map(field => field.fieldName);
  const texts = await splitJsonTexts(input, names, workspaceId, { any: true });
  const values = texts.map(textValue => ({ textValue }));
  const isText = fields.map(field => field.fieldType === FormFieldType.STRING);
  // Two asks: a text field's value is never read, only its hash.
  const ask = (text: boolean) => values.filter((_, i) => isText[i] === text);
  const [hashed, read] = await Promise.all([
    deriveFactsFor('FormEntityValues', ['textValue'], ask(true), { textValue: { textHash: derive.textHash } }, workspaceId),
    deriveFactsFor(
      'FormEntityValues',
      ['textValue'],
      ask(false),
      { textValue: { textHash: derive.textHash, shortList: derive.shortList, shortText: derive.shortText, token: derive.token } },
      workspaceId,
    ),
  ]);
  let nextText = 0;
  let nextRead = 0;
  return Object.fromEntries(
    names.flatMap((name, i) => {
      const fact = isText[i] ? hashed[nextText++]?.textValue : read[nextRead++]?.textValue;
      // No textHash: blank, so the object didn't hold the field.
      if (!fact?.textHash) return [];
      const short = 'token' in fact ? (fact.shortList ?? fact.shortText ?? fact.token ?? null) : null;
      return [[name, new SealedFormValue(texts[i], fact.textHash, short)]];
    }),
  );
};

/**
 * Partial variant used by update flows: only the provided fields are written,
 * and per-field problems are collected into `validationErrors` instead of
 * throwing, so a caller can surface all issues at once. `requireAllRequiredFields`
 * defaults to true — update paths should pass `false` so a partial field update
 * does not demand every required field on the board form.
 */
export const buildPartialCustomFieldWritePayload = async (
  boardId: string,
  workspaceId: string,
  dynamicFields: Record<string, unknown> | undefined,
  options?: { requireAllRequiredFields?: boolean; textFields?: UnreadableString },
): Promise<{
  customFieldValues?: CustomFieldWritePayload;
  validationErrors: Array<{ error: string; code: 'VALIDATION_ERROR' }>;
}> => {
  const normalizedInput = dynamicFields ?? {};
  const validationErrors: Array<{ error: string; code: 'VALIDATION_ERROR' }> = [];
  const requireAllRequiredFields = options?.requireAllRequiredFields ?? true;

  const formMapping = await prismaClient.formContextMapping.findFirst({
    where: {
      contextId: boardId,
      contextType: FormContextType.BOARD,
      entityType: FormEntityType.TICKET,
    },
    select: { formId: true },
  });

  if (!formMapping) {
    if (Object.keys(normalizedInput).length > 0) {
      validationErrors.push({
        error: `No form configured for board ${boardId}`,
        code: 'VALIDATION_ERROR',
      });
      logger.warn('[TicketCustomField] rejecting all fields: no form configured for board', {
        boardId,
        receivedFieldNames: Object.keys(normalizedInput).slice(0, 50),
      });
    }
    return { validationErrors };
  }

  const formFields = await resolveFormFieldDefinitionsForForm(prismaClient, formMapping.formId);
  const texts = options?.textFields
    ? await splitTextFields(options.textFields, formFields, workspaceId)
    : new Map<string, { value: UnreadableString; textHash: string }>();

  const fieldByName = new Map(formFields.map(field => [field.fieldName, field]));

  if (requireAllRequiredFields) {
    const requiredFields = formFields
      .filter(field => !field.isOptional)
      .map(field => field.fieldName)
      .filter(fieldName => !texts.has(fieldName))
      .filter(fieldName => normalizedInput[fieldName] === undefined || normalizedInput[fieldName] === null);

    if (requiredFields.length > 0) {
      validationErrors.push({
        error: `Missing required custom fields: ${requiredFields.join(', ')}`,
        code: 'VALIDATION_ERROR',
      });
      logger.warn('[TicketCustomField] required fields not sent', {
        boardId,
        missingRequiredFields: requiredFields.slice(0, 50),
        receivedFieldNames: Object.keys(normalizedInput).slice(0, 50),
      });
    }
  }

  const fieldValues: CustomFieldWritePayload['fieldValues'] = [...texts].map(([fieldName, text]) => ({
    fieldName,
    fieldId: fieldByName.get(fieldName)!.id,
    fieldValue: '',
    ...text,
  }));

  for (const [fieldName, rawValue] of Object.entries(normalizedInput)) {
    if (texts.has(fieldName)) continue;
    const field = fieldByName.get(fieldName);
    if (!field) {
      validationErrors.push({
        error: `Unknown custom field: ${fieldName}`,
        code: 'VALIDATION_ERROR',
      });
      const lowered = fieldName.trim().toLowerCase();
      logger.warn('[TicketCustomField] rejecting field: not defined on this board form', {
        boardId,
        fieldName,
        receivedType: Array.isArray(rawValue) ? 'array' : typeof rawValue,
        caseVariantOnForm: formFields.map(f => f.fieldName).find(n => n !== fieldName && n.trim().toLowerCase() === lowered),
        formFieldNames: formFields.map(f => f.fieldName).slice(0, 50),
      });
      continue;
    }

    if (rawValue instanceof SealedFormValue && field.fieldType === FormFieldType.STRING) {
      // No textHash means the text is blank.
      if (rawValue.textHash) {
        fieldValues.push({
          fieldName,
          fieldId: field.id,
          fieldValue: '',
          value: rawValue.sealed as unknown as Prisma.InputJsonValue,
          textHash: rawValue.textHash,
        });
      }
      continue;
    }

    try {
      const normalized = normalizeCustomFieldValue(field, rawValue instanceof SealedFormValue ? rawValue.short : rawValue);
      const fieldValue = {
        fieldName,
        fieldId: field.id,
        fieldValue: normalized.fieldValue,
        value: normalized.value,
      };

      await validateUserCustomFieldReferences(
        [{
          fieldName,
          fieldType: field.fieldType,
          value: fieldValue.value,
        }],
        workspaceId,
      );

      fieldValues.push(fieldValue);
      logger.info('[TicketCustomField] accepting field', {
        boardId,
        fieldName,
        fieldType: field.fieldType,
        receivedType: Array.isArray(rawValue) ? 'array' : typeof rawValue,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : `Invalid value for field "${fieldName}"`;
      validationErrors.push({
        error: reason,
        code: 'VALIDATION_ERROR',
      });
      logger.warn('[TicketCustomField] rejecting field: invalid value', {
        boardId,
        fieldName,
        expectedType: field.fieldType,
        receivedType: Array.isArray(rawValue) ? 'array' : typeof rawValue,
        reasonCode: 'INVALID_VALUE',
      });
    }
  }

  if (fieldValues.length === 0) {
    return { validationErrors };
  }

  return {
    customFieldValues: {
      formId: formMapping.formId,
      contextId: boardId,
      fieldValues,
    },
    validationErrors,
  };
};

/**
 * A single custom field whose value was (re)written by `syncCustomFieldValues`,
 * carrying both the new value and its previous value so downstream side effects
 * can compute deltas.
 */
export type ChangedCustomField = {
  fieldId: string;
  fieldName: string;
  fieldType: FormFieldType;
  newActualValue: Prisma.InputJsonValue | UnreadableString;
  newFieldValue: string;
  previousValue: StoredFormValue | undefined;
  hadPreviousValue: boolean;
  /** Whether the write changed the value: a re-submitted one must not fire automations. */
  valueChanged: boolean;
};

/** Coerce an arbitrary custom-field value into the automation TicketChange scalar shape. Sealed text becomes null. */
export const toTicketChangeValue = (value: unknown): string | number | null => {
  if (value instanceof UnreadableString) return null;
  if (typeof value === 'string' || typeof value === 'number') return value;
  if (value === null || value === undefined) return null;
  return String(value);
};

/** One field's change for automations: a text field's new text goes sealed in `text`, never in the values. */
export const toFormFieldChange = (fieldType: FormFieldType, previous: unknown, next: unknown): FormFieldChange =>
  fieldType === FormFieldType.STRING
    ? { previousValue: null, newValue: null, text: sealedFieldText(next) }
    : { previousValue: toTicketChangeValue(previous), newValue: toTicketChangeValue(next) };

/**
 * A create or update request's text values (`textFields`: one sealed JSON object, name to text), each sealed on
 * its own with its textHash, by field name. Fields that were left blank are absent.
 */
export const splitTextFields = async (
  textFields: UnreadableString,
  fields: ReadonlyArray<{ fieldName: string; fieldType: string }>,
  workspaceId: string,
): Promise<Map<string, { value: UnreadableString; textHash: string }>> => {
  const names = fields.filter(field => field.fieldType === FormFieldType.STRING).map(field => field.fieldName);
  const texts = await splitJsonTexts(textFields, names, workspaceId);
  const facts = await deriveFactsFor(
    'FormEntityValues',
    ['textValue'],
    texts.map(textValue => ({ textValue })),
    { textValue: { textHash: derive.textHash } },
    workspaceId,
  );
  return new Map(
    names.flatMap((name, index) => {
      const textHash = facts[index]?.textValue?.textHash;
      return textHash ? [[name, { value: texts[index], textHash }] as const] : [];
    }),
  );
};

/**
 * Build the formFieldChanges record for a freshly created ticket: every field
 * becomes `{ previousValue: null, newValue }` and is keyed three ways (id, name,
 * lowercase name) so automation conditions resolve regardless of which form the
 * user referenced. Mirrors the keying used by emitCustomFieldWriteSideEffects.
 */
export const buildCreationFormFieldChanges = (
  fields: ReadonlyArray<{ fieldId: string; fieldName: string; fieldType: FormFieldType; value: unknown }>,
): FormFieldChanges => {
  const changes = new Map<string, FormFieldChange>();
  for (const field of fields) {
    const entry = toFormFieldChange(field.fieldType, null, field.value);
    changes.set(field.fieldId, entry);
    changes.set(field.fieldName, entry);
    changes.set(field.fieldName.toLowerCase(), entry);
  }
  return Object.fromEntries(changes);
};

/** Structural equality for custom-field values (handles arrays/objects, not just scalars). */
const customFieldValuesEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  try {
    return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  } catch {
    return false;
  }
};

/**
 * Replicate — for direct-Prisma custom-field writes — the same side effects the
 * Zero `FormEntityValuesSideEffectHandler` performs when `form_entity_values` is
 * mutated through the Zero pipeline:
 *   1. reindex the ticket in Vespa (custom fields are searchable/filterable),
 *   2. broadcast the kanban-count delta so custom-field grouped columns move
 *      without waiting for the counts UI stale window,
 *   3. emit ADDITIONAL_FORM_FIELD_UPDATED to workspace apps (one per field), and
 *   4. fire the TICKET_UPDATED automation trigger for fields that actually changed.
 *
 * Everything here is best-effort: the form values are already committed, so a
 * side-effect failure must never fail the caller's request. Activity rows are
 * NOT emitted here — `syncCustomFieldValues` already writes them.
 */
export const emitCustomFieldWriteSideEffects = async (
  ticketId: string,
  changedFields: ChangedCustomField[],
  updatedBy: string,
): Promise<void> => {
  if (changedFields.length === 0) return;

  const ticket = await prismaClient.ticket.findUnique({
    where: { id: ticketId },
    select: {
      id: true,
      boardId: true,
      channelId: true,
      projectId: true,
      conversationId: true,
      workspaceId: true,
      createdBy: true,
    },
  });
  if (!ticket) {
    logger.warn('[TicketCustomFieldService] Ticket not found for custom-field side effects:', ticketId);
    return;
  }

  // 1. Reindex the ticket in Vespa, plus every mail in its conversation.
  //    Mail docs snapshot the ticket's form fields at index time (mapEmail →
  //    loadTicketFormFields), so a ticket-only feed leaves `ticketFormFields`
  //    stale on the desk mails until something else re-feeds them.
  try {
    await vespaQueue.addJob({
      schema: ticketSchema,
      jobType: 'feed',
      docId: ticketId,
      userId: updatedBy,
      ...(ticket.workspaceId ? { workspaceId: ticket.workspaceId } : {}),
    });

    if (ticket.conversationId) {
      const emails = await prismaClient.email.findMany({
        where: { conversationId: ticket.conversationId },
        select: { id: true },
      });
      await Promise.all(emails.map(email => vespaQueue.addJob({
        schema: mailSchema,
        jobType: 'feed',
        docId: email.id,
        userId: updatedBy,
        ...(ticket.workspaceId ? { workspaceId: ticket.workspaceId } : {}),
      })));
    }
  } catch (error) {
    logger.error('[TicketCustomFieldService] Failed to queue Vespa feed after custom-field write:', {
      ticketId,
      error: error,
    });
  }

  // 2. Broadcast the kanban-count delta (current vs a snapshot reflecting the
  //    pre-write value of every changed field).
  try {
    const currentSnapshot = await buildKanbanCountsSnapshot(ticketId);
    if (currentSnapshot) {
      const previousSnapshot = withFormFieldValues(
        currentSnapshot,
        new Map(changedFields.map(field => [field.fieldId, field.hadPreviousValue ? (field.previousValue ?? null) : undefined])),
      );
      websocketService.broadcastTicketCountsUpdate({
        operation: 'update',
        ticket: currentSnapshot,
        previousTicket: previousSnapshot,
      });
      // Custom-field values feed dynamicFieldFilters in desk payloads, so label
      // badges need invalidation on every custom-field write too.
      if (currentSnapshot.channelId) {
        websocketService.broadcastLabelUnreadCountsUpdate(currentSnapshot.channelId);
      }
    }
  } catch (error) {
    logger.error('[TicketCustomFieldService] Failed to broadcast ticket counts after custom-field write:', {
      ticketId,
      error: error,
    });
  }

  // 3. Emit ADDITIONAL_FORM_FIELD_UPDATED per field, and 4. fire TICKET_UPDATED
  //    for the fields that actually changed value.
  try {
    const board = await prismaClient.board.findUnique({
      where: { id: ticket.boardId },
      select: { name: true },
    });

    let channelId = ticket.channelId ?? '';
    if (ticket.conversationId) {
      const conversation = await prismaClient.conversation.findUnique({
        where: { conversationId: ticket.conversationId },
        select: { channelId: true },
      });
      channelId = conversation?.channelId || channelId;
    }

    const formFieldChanges: FormFieldChanges = {};

    for (const field of changedFields) {
      const previousRaw = field.hadPreviousValue ? field.previousValue : undefined;
      const previousFormValue = field.hadPreviousValue
        ? toEventFieldValue(previousRaw ?? null) || undefined
        : undefined;

      const payload: AdditionalFormFieldUpdatedPayload = {
        ticketId,
        conversationId: ticket.conversationId || '',
        channelId,
        boardId: ticket.boardId,
        boardName: board?.name || '',
        fieldName: field.fieldName,
        fieldValue: toEventFieldValue(field.newActualValue) || '',
        previousValue: previousFormValue,
        updatedBy,
        workspaceId: ticket.workspaceId,
      };

      const event: BaseAppEvent = {
        eventType: AppEventType.ADDITIONAL_FORM_FIELD_UPDATED,
        payload,
        timestamp: new Date().toISOString(),
      };
      void emitEventToChannelApps(channelId, event);

      // Skip no-op writes for the automation trigger so identical re-submits do
      // not spam TICKET_UPDATED automations.
      if (field.valueChanged) {
        const changeEntry = toFormFieldChange(field.fieldType, previousRaw ?? null, field.newActualValue);
        formFieldChanges[field.fieldId] = changeEntry;
        formFieldChanges[field.fieldName] = changeEntry;
        formFieldChanges[field.fieldName.toLowerCase()] = changeEntry;
      }
    }

    if (Object.keys(formFieldChanges).length > 0) {
      void emitTicketUpdated({
        ticket,
        changes: {},
        formFieldChanges,
        performedById: updatedBy,
      });
    }
  } catch (error) {
    logger.error('[TicketCustomFieldService] Failed to emit form-field events after custom-field write:', {
      ticketId,
      error: error,
    });
  }
};

/**
 * Persist a resolved custom-field payload onto a ticket. Version-slices per
 * (entityId, entityType, contextId), upserts one `form_entity_values` row per
 * field using the composite unique key, writes a METADATA TicketActivity
 * capturing the old/new value for each field, and then fires the same
 * best-effort ticket side effects (Vespa reindex, kanban-count broadcast,
 * app + automation events) that the Zero form-entity-values handler performs —
 * so direct-Prisma custom-field writes stay consistent with Zero-driven ones.
 */
export const syncCustomFieldValues = async (
  ticketId: string,
  customFieldValues: CustomFieldWritePayload,
  updatedBy: string,
): Promise<void> => {
  const [latestValue] = await findFormEntityValueKeys(prismaClient, {
    where: {
      entityId: ticketId,
      entityType: FormEntityType.TICKET,
      contextId: customFieldValues.contextId,
    },
    orderBy: { version: 'desc' },
    take: 1,
  });
  const currentVersion = latestValue?.version ?? 1;
  const existingValues = await findFormEntityValues(prismaClient, {
    where: {
      entityId: ticketId,
      entityType: FormEntityType.TICKET,
      contextId: customFieldValues.contextId,
      version: currentVersion,
      fieldId: { in: customFieldValues.fieldValues.map(fieldValue => fieldValue.fieldId) },
    },
  });
  const existingValueByFieldId = new Map(
    existingValues.map(value => [value.fieldId, value]),
  );
  const workspaceId = await resolveWorkspaceIdFromModel(prismaClient, 'ticket', { id: ticketId });
  const definitions = await resolveFieldDefinitionsByIds(
    prismaClient,
    customFieldValues.fieldValues.map(fieldValue => fieldValue.fieldId),
  );

  await Promise.all(
    customFieldValues.fieldValues.map(async fieldValue => {
      const existingValue = existingValueByFieldId.get(fieldValue.fieldId);
      await upsertFormEntityValue(prismaClient, {
        entityId: ticketId,
        workspaceId,
        entityType: FormEntityType.TICKET,
        formId: customFieldValues.formId,
        fieldId: fieldValue.fieldId,
        contextId: customFieldValues.contextId,
        version: currentVersion,
        fieldType: assertFormFieldType(definitions.get(fieldValue.fieldId)?.fieldType, fieldValue.fieldId),
        value: fieldValue.value,
        textHash: fieldValue.textHash,
        updatedAt: new Date(),
      });

      await createTicketCustomFieldActivity({
        ticketId,
        fieldName: fieldValue.fieldName,
        fieldType: assertFormFieldType(definitions.get(fieldValue.fieldId)?.fieldType, fieldValue.fieldId),
        oldValue: existingValue?.value,
        newValue: fieldValue.value,
        updatedBy,
      });
    }),
  );

  const sameAsStored = (
    stored: FormEntityValueRecord,
    submitted: CustomFieldWritePayload['fieldValues'][number],
  ): boolean =>
    submitted.textHash !== undefined
      ? stored.textHash === submitted.textHash
      : (stored.value as unknown) instanceof UnreadableString
      ? sameStoredValue(stored, submitted.value)
      : customFieldValuesEqual(stored.value, submitted.value);

  const changedFields: ChangedCustomField[] = customFieldValues.fieldValues.map(fieldValue => {
    const existingValue = existingValueByFieldId.get(fieldValue.fieldId);
    return {
      fieldId: fieldValue.fieldId,
      fieldName: fieldValue.fieldName,
      fieldType: assertFormFieldType(definitions.get(fieldValue.fieldId)?.fieldType, fieldValue.fieldId),
      newActualValue: fieldValue.value,
      newFieldValue: fieldValue.fieldValue,
      previousValue: existingValue?.value ?? undefined,
      hadPreviousValue: existingValue !== undefined,
      valueChanged: !existingValue || !sameAsStored(existingValue, fieldValue),
    };
  });

  await emitCustomFieldWriteSideEffects(ticketId, changedFields, updatedBy).catch(error => {
    logger.error('[TicketCustomFieldService] Custom-field side effects failed:', {
      ticketId,
      error: error,
    });
  });
};
