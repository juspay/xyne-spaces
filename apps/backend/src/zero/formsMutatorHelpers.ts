import { z } from 'zod';
import {
  AttachmentEntityType,
  FormEntityType,
  assertFormEntityValueFitsType,
  assertFormFieldType,
  FormFieldType,
  formEntityValueItemId,
  readFormEntityValue,
  resolveParentOption,
  toTypedFormEntityValue,
  type FormFieldValue,
} from '@xyne/shared';
import { hasText, type UnreadableString } from '@xyne/spec';
import { stringFromFormValue } from '@xyne/shared/zero';
import { TEXT_HASH_KEEP, textHashForStorage } from '@xyne/transform';
import { splitJsonTexts } from '@/utils/jsonTexts';
import { zql } from './queries';
import type { UnreadableTransaction } from './unreadableTransaction';
import { mutatorContracts } from '@xyne/spec';

export type BranchableMutatorField = {
  fieldName: string;
  fieldType: FormFieldType;
  fieldEnum?: unknown;
  parentOptionId?: string | null;
};

// Same three rules formsRepository.ts enforces on the REST path: the referenced option must
// exist, its owning field must be Single Select, and that field must not itself be branch-scoped.
// Without this, a client using this mutator directly (bypassing REST) could write a
// parentOptionId that formsRepository.ts would have rejected.
export const validateFieldBranch = (
  field: BranchableMutatorField,
  allFields: readonly BranchableMutatorField[],
): void => {
  if (!field.parentOptionId) return;

  const resolved = resolveParentOption(allFields, field.parentOptionId);
  if (!resolved) {
    throw new Error(
      `Field "${field.fieldName}" references an option that doesn't exist on any field in this form`,
    );
  }
  if (resolved.parentField.fieldType !== FormFieldType.SINGLE_SELECT) {
    throw new Error(`Field "${field.fieldName}" can only belong to a branch of a Single Select field`);
  }
  if (resolved.parentField.parentOptionId) {
    throw new Error(
      `Field "${field.fieldName}" cannot belong to a branch of "${resolved.parentField.fieldName}" — that field is itself in a branch, only one level is allowed`,
    );
  }
};

export const validateFieldBranches = (fields: readonly BranchableMutatorField[]): void => {
  for (const field of fields) {
    validateFieldBranch(field, fields);
  }
};

export const validateUniqueFieldNames = (fields: readonly BranchableMutatorField[]): void => {
  const seen = new Set<string>();

  for (const field of fields) {
    const normalizedName = field.fieldName.trim().toLowerCase();
    if (!normalizedName) continue;

    if (seen.has(normalizedName)) {
      throw new Error('Duplicate field names are not allowed');
    }
    seen.add(normalizedName);
  }
};

// Mirrors ticketController.ts's REST-side active-field check. formEntityValue is a separate
// write path (ticket-detail inline edits, stage forms) that REST validation never sees, so a
// branch-scoped field's parent value has to be checked here too, not just on field definitions.
export async function assertFieldIsCurrentlyActive(
  tx: UnreadableTransaction,
  field: { id: string; formId: string; fieldName: string; parentOptionId?: string | null },
  entityId: string,
  entityType: string,
): Promise<void> {
  if (!field.parentOptionId) return;

  const siblingRows = await tx.run(
    zql.form_fields.where('formId', field.formId).related('globalField'),
  );
  const siblingFields = siblingRows.flatMap(row => {
    const fieldName = row.globalField?.fieldName ?? row.fieldName;
    const fieldType = row.globalField?.fieldType ?? row.fieldType;
    // Prefer the canonical {id,value}[] (fieldOptions) so resolveParentOption can match the
    // child's parentOptionId; fieldEnum is now the string[] projection with no option ids.
    const fieldEnum =
      row.globalField?.fieldOptions ??
      row.globalField?.fieldEnum ??
      row.fieldOptions ??
      row.fieldEnum;
    if (!fieldName || !fieldType) return [];

    return [{
      ...row,
      id: row.globalFieldId ?? row.id,
      fieldName,
      fieldType,
      fieldEnum,
    }];
  });
  const resolved = resolveParentOption(siblingFields, field.parentOptionId);
  if (!resolved) {
    throw new Error(
      `Field "${field.fieldName}" is not applicable — its branch reference is invalid`,
    );
  }

  const parentValues = await tx.run(
    zql.form_entity_values
      .where('entityId', entityId)
      .where('entityType', entityType)
      .where('fieldId', resolved.parentField.id)
      .orderBy('updatedAt', 'desc')
      .limit(1)
      .related('items'),
  );
  // The parent is a SINGLE_SELECT, so its (unreadable) text column is never the value.
  const parentRaw = parentValues[0] ? readFormEntityValue({ ...parentValues[0], textValue: null }) : null;
  const parentEffectiveValue = typeof parentRaw === 'string' ? parentRaw : null;

  if (resolved.option.value !== parentEffectiveValue) {
    throw new Error(
      `Field "${field.fieldName}" is not applicable for the currently selected value of its parent field`,
    );
  }
}

/**
 * A STRING field's new text as the mutator stores it, without reading it. Undefined: the mutator takes
 * text in newValue (older ones). 'none': it takes text in textValue, and none was sent.
 */
export type FormEntityText = { textValue: UnreadableString | null; textHash: string | null } | 'none';

/** The text createV3 / updateV2 were sent (null clears it), with the hash derived from it. */
export const toFormEntityText = (
  textValue: UnreadableString | null | undefined,
  facts: { textHash: string | null } | undefined,
): FormEntityText => {
  if (textValue === undefined) return 'none';
  if (!hasText(textValue)) return { textValue: null, textHash: null };
  if (!facts) throw new Error('textValue came without its textHash');
  return facts.textHash === null ? { textValue: null, textHash: null } : { textValue, textHash: facts.textHash };
};

export const FORM_VALUE_CHANGED_MESSAGE =
  'Form value changed. Review the latest form changes before saving.';

type ActiveCheckField = {
  id: string;
  formId: string;
  fieldName: string;
  parentOptionId?: string | null;
};

type DocAttachmentCheck = {
  entityType: string;
  fieldType: FormFieldType;
  storedValue: string[] | string | null;
  formEntityValueId: string;
};

// A form value that has been written but not yet validated. Validation is deferred to
// assertFormEntityValueWrites so a batch can write a parent and its branch children before
// checking either.
export type FormEntityValueWrite = {
  formEntityValueId: string;
  fieldId: string;
  entityId: string;
  entityType: string;
  fieldName: string | null;
  activeCheckField: ActiveCheckField | null;
  docCheck: DocAttachmentCheck | null;
};

// Membership row of a field in a form, either a global field's row or a legacy definition row.
type FormFieldMembership = {
  id: string;
  formId: string;
  globalFieldId?: string | null;
  fieldName?: string | null;
  parentOptionId?: string | null;
  globalField?: { fieldName?: string | null } | null;
};

const toStoredFormValue = (fieldType: FormFieldType | null | undefined, newValue: string[]): string[] | string | null => {
  const isMultiValue = fieldType === FormFieldType.MULTI_SELECT || fieldType === FormFieldType.USER;
  // MULTI_SELECT/USER keep the array (including empty); everything else stores its first element.
  return isMultiValue ? newValue : newValue[0] || null;
};

const toActiveCheckField = (
  membership: FormFieldMembership,
  fallbackFieldName: string | null,
): ActiveCheckField => ({
  id: membership.globalFieldId ?? membership.id,
  formId: membership.formId,
  fieldName: membership.globalField?.fieldName ?? membership.fieldName ?? fallbackFieldName ?? 'Field',
  parentOptionId: membership.parentOptionId,
});

const toDocCheck = (
  entityType: string,
  fieldType: FormFieldType | null | undefined,
  storedValue: string[] | string | null,
  formEntityValueId: string,
): DocAttachmentCheck | null =>
  fieldType === FormFieldType.DOC
    ? { entityType, fieldType, storedValue, formEntityValueId }
    : null;

// DOC values point at an attachment the upload pipeline already bound to this form value row
// (POST /attachments/upload writes it with entityType=FORM_ENTITY_VALUE and entityId = the row
// id pre-allocated client-side), so no claim happens here — only a check that it matches.
async function assertDocAttachmentBound(
  tx: UnreadableTransaction,
  check: DocAttachmentCheck,
): Promise<void> {
  if (check.entityType !== FormEntityType.TICKET || check.fieldType !== FormFieldType.DOC) return;
  const attachmentId = stringFromFormValue(check.storedValue);
  if (!attachmentId) return;

  const attachment = await tx.run(zql.message_attachments.where('id', attachmentId).one());
  if (
    attachment &&
    (attachment.entityId !== check.formEntityValueId ||
      attachment.entityType !== AttachmentEntityType.FORM_ENTITY_VALUE)
  ) {
    throw new Error('Attachment is not bound to this form value');
  }
}

export type CreateFormEntityValueInput = {
  workspaceId: string;
  id: string;
  entityId: string;
  entityType: FormEntityType;
  fieldId: string;
  formId: string;
  newValue: string[];
  text?: FormEntityText;
  timestamp: number;
  contextId?: string;
  version?: number;
};

// Inserts a form value. Validation is left to assertFormEntityValueWrites, which callers must
// run once every write in the transaction is done.
export async function writeFormEntityValueCreate(
  tx: UnreadableTransaction,
  input: CreateFormEntityValueInput,
): Promise<FormEntityValueWrite> {
  const { workspaceId, id, entityId, entityType, fieldId, formId, newValue, text, timestamp, contextId, version } = input;

  // fieldId may reference a new global_fields definition or a legacy form_fields row.
  const globalField = await tx.run(zql.global_fields.where('id', fieldId).one());
  const legacyField = globalField
    ? null
    : await tx.run(zql.form_fields.where('id', fieldId).related('globalField').one());

  const resolvedFieldId = globalField?.id ?? legacyField?.globalFieldId ?? legacyField?.id;
  const fieldType = globalField?.fieldType ?? legacyField?.globalField?.fieldType ?? legacyField?.fieldType;
  if (!resolvedFieldId || !fieldType) {
    throw new Error('Form field not found');
  }

  let membership: FormFieldMembership | undefined;
  if (globalField) {
    membership = await tx.run(
      zql.form_fields
        .where('formId', formId)
        .where('globalFieldId', globalField.id)
        .related('globalField')
        .one(),
    );
    if (!membership) {
      throw new Error('Form field not found in this form');
    }
  } else if (!legacyField || legacyField.formId !== formId) {
    throw new Error('Form field not found in this form');
  } else {
    membership = legacyField;
  }
  const fieldName =
    globalField?.fieldName ?? legacyField?.globalField?.fieldName ?? legacyField?.fieldName ?? null;

  const valueToStore = toStoredFormValue(fieldType, newValue);
  await insertFormEntityValue(tx, {
    id,
    workspaceId,
    formId,
    entityId,
    entityType,
    fieldId: resolvedFieldId,
    contextId,
    version: version ?? 1,
    fieldType: assertFormFieldType(fieldType, resolvedFieldId),
    value: valueToStore,
    text,
    timestamp,
  });

  return {
    formEntityValueId: id,
    fieldId: resolvedFieldId,
    entityId,
    entityType,
    fieldName,
    activeCheckField: toActiveCheckField(membership, fieldName),
    docCheck: toDocCheck(entityType, fieldType, valueToStore, id),
  };
}

export type UpdateFormEntityValueInput = {
  formEntityValueId: string;
  newValue: string[];
  text?: FormEntityText;
  updatedAt: number;
  expectedValueUpdatedAt?: number | null;
};

// The form a batch is saving: every value it updates must belong to this entity, this form
// and this context.
export type FormEntityValueBatchScope = {
  entityId: string;
  entityType: string;
  formId: string;
  contextId?: string;
};

// Updates a form value. Same contract as writeFormEntityValueCreate. With `scope` (batch
// saves), the row must belong to that entity and context and its field to that form; the
// branch check then uses the field's placement in that form.
export async function writeFormEntityValueUpdate(
  tx: UnreadableTransaction,
  input: UpdateFormEntityValueInput,
  scope?: FormEntityValueBatchScope,
): Promise<FormEntityValueWrite> {
  const { formEntityValueId, newValue, text, updatedAt, expectedValueUpdatedAt } = input;

  const formEntityValue = await tx.run(
    zql.form_entity_values
      .where('id', formEntityValueId)
      .related('formField')
      .related('globalField')
      .one(),
  );
  if (!formEntityValue) {
    throw new Error('Form entity value not found');
  }

  if (scope) {
    if (
      formEntityValue.entityId !== scope.entityId ||
      formEntityValue.entityType !== scope.entityType
    ) {
      throw new Error('Form entity value does not belong to this entity');
    }
    if ((formEntityValue.contextId ?? null) !== (scope.contextId ?? null)) {
      throw new Error('Form entity value does not belong to this form context');
    }
    if (formEntityValue.formId !== scope.formId) {
      throw new Error('Form entity value does not belong to this form');
    }
  }

  if (
    expectedValueUpdatedAt !== undefined &&
    (formEntityValue.updatedAt ?? null) !== expectedValueUpdatedAt
  ) {
    throw new Error(FORM_VALUE_CHANGED_MESSAGE);
  }

  const fieldType = formEntityValue.globalField?.fieldType ?? formEntityValue.formField?.fieldType;
  const resolvedFieldName =
    formEntityValue.globalField?.fieldName ?? formEntityValue.formField?.fieldName ?? null;
  const membership = formEntityValue.formField
    ?? (formEntityValue.globalField
      ? await tx.run(
        zql.form_fields
          .where('formId', formEntityValue.formId)
          .where('globalFieldId', formEntityValue.globalField.id)
          .related('globalField')
          .one(),
      )
      : null);
  const valueToStore = toStoredFormValue(fieldType, newValue);
  await updateFormEntityValue(tx, {
    id: formEntityValueId,
    workspaceId: formEntityValue.workspaceId,
    fieldType: assertFormFieldType(fieldType, formEntityValue.fieldId),
    value: valueToStore,
    text,
    updatedAt,
  });

  return {
    formEntityValueId,
    fieldId: formEntityValue.fieldId,
    entityId: formEntityValue.entityId,
    entityType: formEntityValue.entityType,
    fieldName: resolvedFieldName,
    activeCheckField: membership ? toActiveCheckField(membership, resolvedFieldName) : null,
    docCheck: toDocCheck(formEntityValue.entityType, fieldType, valueToStore, formEntityValueId),
  };
}

// Validates writes against the transaction's final state: every branch-activity check first,
// then every DOC attachment check (the same error precedence the single-value mutators had).
export async function assertFormEntityValueWrites(
  tx: UnreadableTransaction,
  writes: readonly FormEntityValueWrite[],
): Promise<void> {
  for (const write of writes) {
    if (!write.activeCheckField) continue;
    await assertFieldIsCurrentlyActive(
      tx,
      write.activeCheckField,
      write.entityId,
      write.entityType,
    );
  }
  for (const write of writes) {
    if (write.docCheck) await assertDocAttachmentBound(tx, write.docCheck);
  }
}

/** The args of `formEntityValue.upsertMany`: its contract's schema. */
export const upsertManyFormEntityValuesArgs = mutatorContracts['formEntityValue.upsertMany'].schema;

export type UpsertManyFormEntityValuesArgs = z.infer<typeof upsertManyFormEntityValuesArgs>;

// Writes every value of one entity's form in a single transaction, then validates the result.
// A child field is checked against its parent's new value no matter where either sits in
// `values`, and any failure rolls the whole form back.
export async function upsertManyFormEntityValues(
  tx: UnreadableTransaction,
  workspaceId: string,
  args: UpsertManyFormEntityValuesArgs,
  textHashes: Readonly<Record<string, string>> = {},
): Promise<FormEntityValueWrite[]> {
  const { entityId, entityType, formId, timestamp, contextId, version, values, textValues } = args;
  const textIds = Object.keys(textHashes);
  const sealed = textValues ? await splitJsonTexts(textValues, textIds, workspaceId) : [];
  const texts = new Map(sealed.map((textValue, i) => [textIds[i], { textValue, textHash: textHashes[textIds[i]] }]));
  // Without a newValue the entry is a text one; one with no hash was cleared.
  const valueOf = (id: string, newValue: string[] | undefined): { newValue: string[]; text?: FormEntityText } =>
    newValue ? { newValue } : { newValue: [], text: texts.get(id) ?? { textValue: null, textHash: null } };
  const scope: FormEntityValueBatchScope = { entityId, entityType, formId, contextId };

  const writes: FormEntityValueWrite[] = [];
  const writtenFieldIds = new Set<string>();
  for (const value of values) {
    const write = value.op === 'create'
      ? await writeFormEntityValueCreate(tx, {
        workspaceId,
        id: value.id,
        entityId,
        entityType,
        fieldId: value.fieldId,
        formId,
        ...valueOf(value.id, value.newValue),
        timestamp,
        contextId,
        version,
      })
      : await writeFormEntityValueUpdate(
        tx,
        {
          formEntityValueId: value.formEntityValueId,
          ...valueOf(value.formEntityValueId, value.newValue),
          updatedAt: timestamp,
          expectedValueUpdatedAt: value.expectedValueUpdatedAt,
        },
        scope,
      );
    // Catches what the schema can't see: two entries resolving to the same field (e.g. a
    // create by global id and an update of that field's row).
    if (writtenFieldIds.has(write.fieldId)) {
      throw new Error(`Field "${write.fieldName ?? write.fieldId}" appears more than once in this save`);
    }
    writtenFieldIds.add(write.fieldId);
    writes.push(write);
  }

  await assertFormEntityValueWrites(tx, writes);
  return writes;
}

// Dual write: clients that still read actualFieldValue keep seeing current values. Text gets no second copy.
const legacyJsonValue = (fieldType: FormFieldType, value: unknown): FormFieldValue => {
  if (fieldType === FormFieldType.STRING || value === null || value === undefined) return null;
  if (typeof value === 'string' || Array.isArray(value)) return value as FormFieldValue;
  return String(value);
};

/**
 * `textHash` as a mutator stores it. Text that holds a DLP token is not hashed (TEXT_HASH_KEEP):
 * the DLP scan that follows stores the fingerprint of the original value. Until then an update
 * leaves the column as it is and a create sets it to null.
 */
const storedTextHash = (hash: string | null, mode: 'create' | 'update'): { textHash?: string | null } =>
  hash !== TEXT_HASH_KEEP ? { textHash: hash } : mode === 'create' ? { textHash: null } : {};

const storedFormEntityValueFields = (fieldType: FormFieldType, value: unknown, fieldId: string, text: FormEntityText | undefined, mode: 'create' | 'update') => {
  if (text === 'none') {
    if (fieldType === FormFieldType.STRING) throw new Error('A STRING field is saved with textValue, not newValue');
  } else if (text) {
    if (fieldType !== FormFieldType.STRING) throw new Error('Only a STRING field is saved with textValue');
    const { columns, items } = toTypedFormEntityValue(FormFieldType.STRING, null);
    // A copy an older write left must not stay.
    return { fields: { ...columns, textValue: text.textValue, ...storedTextHash(text.textHash, mode), actualFieldValue: null }, items };
  }
  const typed = toTypedFormEntityValue(assertFormFieldType(fieldType, fieldId), value);
  assertFormEntityValueFitsType(fieldType, value, typed);
  // Hashed from the text as stored (textHashInput is lowercased, which would hide a token).
  const textHash = storedTextHash(typed.columns.textValue === null ? null : textHashForStorage(typed.columns.textValue), mode);
  return { fields: { ...typed.columns, ...textHash, actualFieldValue: legacyJsonValue(fieldType, value) }, items: typed.items };
};

// Makes the value's form_entity_value_items rows exactly `items`. Item ids are derived, so
// re-adding an item keeps its row and the client's optimistic rows match the server's.
async function replaceFormEntityValueItems(
  tx: UnreadableTransaction,
  value: { id: string; workspaceId: string },
  items: readonly string[],
  createdAt: number,
): Promise<void> {
  const wanted = new Set(items);
  const existing = await tx.run(zql.form_entity_value_items.where('valueId', value.id));
  const existingItems = new Set(existing.map(row => row.item));
  for (const row of existing) {
    if (!wanted.has(row.item)) await tx.mutate.form_entity_value_items.delete({ id: row.id });
  }
  for (const item of wanted) {
    if (existingItems.has(item)) continue;
    await tx.mutate.form_entity_value_items.insert({
      id: formEntityValueItemId(value.id, item),
      workspaceId: value.workspaceId,
      valueId: value.id,
      item,
      createdAt,
    });
  }
}

/**
 * The only Zero writes of form_entity_values and its items: callers pass the field's type
 * and value, and the storage (typed columns, textHash, item rows) stays here. The
 * local-rules/form-entity-values-through-repository lint rule enforces it.
 */
export async function insertFormEntityValue(
  tx: UnreadableTransaction,
  input: {
    id: string;
    workspaceId: string;
    formId: string;
    entityId: string;
    entityType: string;
    fieldId: string;
    contextId?: string | undefined;
    version: number;
    fieldType: FormFieldType;
    value: unknown;
    text?: FormEntityText | undefined;
    timestamp: number;
  },
): Promise<void> {
  const stored = storedFormEntityValueFields(input.fieldType, input.value, input.id, input.text, 'create');
  await tx.mutate.form_entity_values.insert({
    workspaceId: input.workspaceId,
    id: input.id,
    formId: input.formId,
    entityId: input.entityId,
    entityType: input.entityType,
    fieldId: input.fieldId,
    ...(input.contextId && { contextId: input.contextId }),
    version: input.version,
    fieldValue: '',
    ...stored.fields,
    createdAt: input.timestamp,
    updatedAt: input.timestamp,
  });
  await replaceFormEntityValueItems(tx, input, stored.items, input.timestamp);
}

export async function updateFormEntityValue(
  tx: UnreadableTransaction,
  input: {
    id: string;
    workspaceId: string;
    fieldType: FormFieldType;
    value: unknown;
    text?: FormEntityText | undefined;
    updatedAt: number;
  },
): Promise<void> {
  const stored = storedFormEntityValueFields(input.fieldType, input.value, input.id, input.text, 'update');
  await tx.mutate.form_entity_values.update({ id: input.id, ...stored.fields, updatedAt: input.updatedAt });
  await replaceFormEntityValueItems(tx, input, stored.items, input.updatedAt);
}

/** Moves a row to another field or version without touching its value. */
export async function moveFormEntityValue(
  tx: UnreadableTransaction,
  input: { id: string; fieldId?: string; version?: number; updatedAt: number },
): Promise<void> {
  await tx.mutate.form_entity_values.update({
    id: input.id,
    ...(input.fieldId !== undefined && { fieldId: input.fieldId }),
    ...(input.version !== undefined && { version: input.version }),
    updatedAt: input.updatedAt,
  });
}

// Zero deletes do not cascade (relationMode = "prisma"), so items are removed explicitly.
export async function deleteFormEntityValue(tx: UnreadableTransaction, id: string): Promise<void> {
  const items = await tx.run(zql.form_entity_value_items.where('valueId', id));
  for (const row of items) await tx.mutate.form_entity_value_items.delete({ id: row.id });
  await tx.mutate.form_entity_values.delete({ id });
}
