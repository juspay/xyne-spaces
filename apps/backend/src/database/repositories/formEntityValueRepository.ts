/**
 * The only Prisma access to form_entity_values and form_entity_value_items.
 *
 * Callers pass a field's type and its value; how the value is stored (typed columns, the
 * textHash of STRING values, one item row per MULTI_SELECT option or USER id) stays in this
 * file. Reads come back with `value` rebuilt by readFormEntityValue, so callers never touch
 * the storage columns. A STRING field's text is sealed (SEALED_COLUMNS): it reads back as an
 * UnreadableString, and a caller that only has it sealed writes it with `text` and its textHash. The local-rules/form-entity-values-through-repository lint rule keeps
 * other files from writing or reading these tables directly.
 */
import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { UnreadableString } from '@xyne/spec';
import {
  type FormEntityValueRead,
  assertFormFieldType,
  FormFieldType,
  formEntityValueItemId,
  readFormEntityValue,
  toTypedFormEntityValue,
} from '@xyne/shared';
import { formEntityValueTextHash } from '@/utils/formEntityValueHash';
import type { DbFormEntityValues, DbTx } from '@/database/db';

type Client = Pick<DbTx, 'formEntityValues' | 'formEntityValueItems'>;

export type FormEntityValueKey = {
  entityId: string;
  entityType: string;
  fieldId: string;
  contextId?: string | null;
  version?: number | null;
};

/**
 * A STRING field's text as a caller that only has it sealed writes it: the text and its textHash
 * (the source row's, or the textHash fact). Null clears it.
 */
export type SealedFormEntityText = { textValue: UnreadableString | null; textHash: string | null };

export type NewFormEntityValue = FormEntityValueKey & {
  id?: string;
  workspaceId: string;
  formId: string;
  fieldType: FormFieldType;
  value: unknown;
  /** Instead of `value`, for a STRING field whose text is sealed. */
  text?: SealedFormEntityText;
  createdAt?: Date;
  updatedAt?: Date;
};

/** A stored value as callers read it: a STRING field's text is sealed. */
export type FormEntityValue = FormEntityValueRead | UnreadableString;

/** A stored value: its row's scalar columns plus the value in the shape callers work with. */
export type FormEntityValueRecord = {
  id: string;
  workspaceId: string;
  entityId: string;
  entityType: string;
  formId: string;
  fieldId: string;
  contextId: string | null;
  version: number | null;
  createdAt: Date;
  updatedAt: Date;
  value: FormEntityValue;
  /** HMAC of the STRING value's lower(trim(text)), for exact-match filters and copies; null otherwise. */
  textHash: string | null;
};

/** The record's text with its hash, for writing it elsewhere; undefined when it holds no text. */
export const sealedTextOf = (record: Pick<FormEntityValueRecord, 'value' | 'textHash'>): SealedFormEntityText | undefined =>
  record.value instanceof UnreadableString ? { textValue: record.value, textHash: record.textHash } : undefined;

const RECORD_SELECT = {
  id: true,
  workspaceId: true,
  entityId: true,
  entityType: true,
  formId: true,
  fieldId: true,
  contextId: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  textValue: true,
  textHash: true,
  numberValue: true,
  dateValue: true,
  boolValue: true,
  plainValue: true,
  items: { select: { item: true }, orderBy: { item: 'asc' } },
} satisfies Prisma.FormEntityValuesSelect;

type SelectedRow = DbFormEntityValues<{ select: typeof RECORD_SELECT }>;

/** A row's scalar columns without its value. */
export type FormEntityValueKeyRecord = Omit<FormEntityValueRecord, 'value' | 'textHash'>;

const KEY_SELECT = {
  id: true,
  workspaceId: true,
  entityId: true,
  entityType: true,
  formId: true,
  fieldId: true,
  contextId: true,
  version: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.FormEntityValuesSelect;

const toRecord = (row: SelectedRow): FormEntityValueRecord => ({
  id: row.id,
  workspaceId: row.workspaceId,
  entityId: row.entityId,
  entityType: row.entityType,
  formId: row.formId,
  fieldId: row.fieldId,
  contextId: row.contextId,
  version: row.version,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  value: readFormEntityValue(row),
  textHash: row.textHash,
});

function storedColumns(fieldType: FormFieldType, value: unknown, fieldId: string, text?: SealedFormEntityText) {
  if (text) {
    if (fieldType !== FormFieldType.STRING) throw new Error(`Custom field ${fieldId}: only a STRING field is written with text`);
    // No dual write: the text can't be read here (as formEntityValue.createV3 on the Zero side).
    const { columns, items } = toTypedFormEntityValue(FormFieldType.STRING, null);
    return {
      data: { actualFieldValue: Prisma.DbNull, ...columns, dateValue: null, ...(text.textValue === null ? { textHash: null } : text) },
      items,
    };
  }
  // A sealed value would read as no text and store an empty field.
  if (value instanceof UnreadableString) throw new Error(`Custom field ${fieldId}: a sealed text is written with text, not value`);
  const typed = toTypedFormEntityValue(assertFormFieldType(fieldType, fieldId), value);
  const { dateValue, ...columns } = typed.columns;
  return {
    data: {
      // Dual write: kept so a rollback to code that reads actualFieldValue still sees current values.
      actualFieldValue:
        value === null || value === undefined ? Prisma.DbNull : (value as Prisma.InputJsonValue),
      ...columns,
      dateValue: dateValue === null ? null : new Date(dateValue),
      textHash: typed.textHashInput === null ? null : formEntityValueTextHash(typed.textHashInput),
    },
    items: typed.items,
  };
}

type Operation = Prisma.PrismaPromise<unknown>;

// A value's row and its items change together. The array form of $transaction keeps every
// statement inside the tenant ACL extension (the callback form is reserved for bypassAcl/);
// inside a caller's transaction the statements simply run in order.
async function runTogether(client: Client, operations: Operation[]): Promise<unknown[]> {
  const withTransaction = client as Client & { $transaction?: (batch: Operation[]) => Promise<unknown[]> };
  if (typeof withTransaction.$transaction === 'function') {
    return withTransaction.$transaction([...operations]);
  }
  const results: unknown[] = [];
  for (const operation of operations) results.push(await operation);
  return results;
}

// Statements that make the value's items exactly `items`. Item ids are derived from the value
// and the item, so items that are already there are skipped rather than duplicated.
function itemOperations(
  client: Client,
  value: { id: string; workspaceId: string },
  items: readonly string[],
  isNewRow = false
): Operation[] {
  const wanted = [...new Set(items)];
  const operations: Operation[] = [];
  if (!isNewRow) {
    operations.push(
      client.formEntityValueItems.deleteMany({
        where: { valueId: value.id, ...(wanted.length > 0 && { item: { notIn: wanted } }) },
      })
    );
  }
  if (wanted.length > 0) {
    operations.push(
      client.formEntityValueItems.createMany({
        data: wanted.map((item) => ({
          id: formEntityValueItemId(value.id, item),
          workspaceId: value.workspaceId,
          valueId: value.id,
          item,
        })),
        skipDuplicates: true,
      })
    );
  }
  return operations;
}

const newRowData = (input: NewFormEntityValue, id: string) => {
  const stored = storedColumns(input.fieldType, input.value, input.fieldId, input.text);
  return {
    stored,
    data: {
      id,
      workspaceId: input.workspaceId,
      formId: input.formId,
      entityId: input.entityId,
      entityType: input.entityType,
      fieldId: input.fieldId,
      contextId: input.contextId ?? null,
      version: input.version ?? null,
      fieldValue: '',
      ...stored.data,
      ...(input.createdAt && { createdAt: input.createdAt }),
      ...(input.updatedAt && { updatedAt: input.updatedAt }),
    },
  };
};

export type WrittenFormEntityValue = { id: string; workspaceId: string };

/** Inserts one value. */
export async function createFormEntityValue(
  client: Client,
  input: NewFormEntityValue
): Promise<WrittenFormEntityValue> {
  const { stored, data } = newRowData(input, input.id ?? randomUUID());
  const row = { id: data.id, workspaceId: data.workspaceId };
  await runTogether(client, [
    client.formEntityValues.create({ data, select: { id: true } }),
    ...itemOperations(client, row, stored.items, true),
  ]);
  return row;
}

type NewRow = ReturnType<typeof newRowData>;

// The unique key only clashes when contextId and version are both set: Postgres treats NULLs
// as distinct.
const uniqueKeyOf = (row: Required<{ [K in keyof FormEntityValueKey]: NonNullable<FormEntityValueKey[K]> | null }>): string | null =>
  row.contextId !== null && row.version !== null
    ? JSON.stringify([row.entityId, row.entityType, row.fieldId, row.contextId, row.version])
    : null;

// The rows createMany's skipDuplicates would insert: those whose id or unique key is neither
// already stored nor used by an earlier row of the same batch.
async function rowsNotYetStored(client: Client, rows: NewRow[]): Promise<NewRow[]> {
  const keyed = rows.filter((row) => uniqueKeyOf(row.data) !== null);
  const existing = await client.formEntityValues.findMany({
    where: {
      OR: [
        { id: { in: rows.map((row) => row.data.id) } },
        ...(keyed.length > 0
          ? [
              {
                entityId: { in: [...new Set(keyed.map((row) => row.data.entityId))] },
                fieldId: { in: [...new Set(keyed.map((row) => row.data.fieldId))] },
                contextId: { not: null },
                version: { not: null },
              },
            ]
          : []),
      ],
    },
    select: { id: true, entityId: true, entityType: true, fieldId: true, contextId: true, version: true },
  });
  const takenIds = new Set(existing.map((row) => row.id));
  const takenKeys = new Set(
    existing.map(uniqueKeyOf).filter((key) => key !== null)
  );
  return rows.filter((row) => {
    const key = uniqueKeyOf(row.data);
    if (takenIds.has(row.data.id) || (key !== null && takenKeys.has(key))) return false;
    takenIds.add(row.data.id);
    if (key !== null) takenKeys.add(key);
    return true;
  });
}

/**
 * Inserts many values, each row together with its items. With skipDuplicates, rows that clash
 * on the id or unique key are left as they are (and keep their items).
 */
export async function createFormEntityValues(
  client: Client,
  inputs: readonly NewFormEntityValue[],
  options: { skipDuplicates?: boolean } = {}
): Promise<{ count: number }> {
  if (inputs.length === 0) return { count: 0 };
  const allRows = inputs.map((input) => newRowData(input, input.id ?? randomUUID()));
  const rows = options.skipDuplicates ? await rowsNotYetStored(client, allRows) : allRows;
  if (rows.length === 0) return { count: 0 };
  const [result] = (await runTogether(client, [
    client.formEntityValues.createMany({
      data: rows.map((row) => row.data),
      ...(options.skipDuplicates && { skipDuplicates: true }),
    }),
    ...rows.flatMap((row) => itemOperations(client, row.data, row.stored.items, true)),
  ])) as [{ count: number }];
  return result;
}

/**
 * Inserts the value, or replaces it if one already exists for the key. contextId and version
 * must be set: Prisma cannot address the unique key through null columns.
 */
export async function upsertFormEntityValue(
  client: Client,
  input: NewFormEntityValue & { contextId: string; version: number }
): Promise<WrittenFormEntityValue> {
  const existing = await client.formEntityValues.findUnique({
    where: {
      entityId_entityType_fieldId_contextId_version: {
        entityId: input.entityId,
        entityType: input.entityType,
        fieldId: input.fieldId,
        contextId: input.contextId,
        version: input.version,
      },
    },
    select: { id: true, workspaceId: true },
  });
  if (!existing) return createFormEntityValue(client, input);
  const stored = storedColumns(input.fieldType, input.value, input.fieldId, input.text);
  await runTogether(client, [
    client.formEntityValues.update({
      where: { id: existing.id },
      data: { ...stored.data, ...(input.updatedAt && { updatedAt: input.updatedAt }) },
      select: { id: true },
    }),
    ...itemOperations(client, existing, stored.items),
  ]);
  return existing;
}

const ownsTransaction = (client: Client): boolean =>
  typeof (client as { $transaction?: unknown }).$transaction === 'function';

const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

// One read-then-write pass of upsertFormEntityValues.
async function writeFormEntityValues(
  client: Client,
  inputs: readonly (NewFormEntityValue & { contextId: string; version: number })[]
): Promise<WrittenFormEntityValue[]> {
  if (inputs.length === 0) return [];
  // The reads come first: the array form of $transaction only takes statements.
  const existingRows = await Promise.all(
    inputs.map((input) =>
      client.formEntityValues.findUnique({
        where: {
          entityId_entityType_fieldId_contextId_version: {
            entityId: input.entityId,
            entityType: input.entityType,
            fieldId: input.fieldId,
            contextId: input.contextId,
            version: input.version,
          },
        },
        select: { id: true, workspaceId: true },
      })
    )
  );
  const written: WrittenFormEntityValue[] = [];
  const operations: Operation[] = [];
  inputs.forEach((input, index) => {
    const existing = existingRows[index];
    if (existing) {
      const stored = storedColumns(input.fieldType, input.value, input.fieldId, input.text);
      operations.push(
        client.formEntityValues.update({
          where: { id: existing.id },
          data: { ...stored.data, ...(input.updatedAt && { updatedAt: input.updatedAt }) },
          select: { id: true },
        }),
        ...itemOperations(client, existing, stored.items)
      );
      written.push(existing);
      return;
    }
    const { stored, data } = newRowData(input, input.id ?? randomUUID());
    const row = { id: data.id, workspaceId: data.workspaceId };
    operations.push(
      client.formEntityValues.create({ data, select: { id: true } }),
      ...itemOperations(client, row, stored.items, true)
    );
    written.push(row);
  });
  await runTogether(client, operations);
  return written;
}

/**
 * upsertFormEntityValue for several values in one transaction: either every value is written or
 * none is. Each key may appear only once.
 */
export async function upsertFormEntityValues(
  client: Client,
  inputs: readonly (NewFormEntityValue & { contextId: string; version: number })[]
): Promise<WrittenFormEntityValue[]> {
  try {
    return await writeFormEntityValues(client, inputs);
  } catch (error) {
    // Another writer added one of these rows between the reads and the batch, so the batch rolled
    // back whole. When the batch is its own transaction, read again and write over that row once.
    if (!isUniqueViolation(error) || !ownsTransaction(client)) throw error;
    return writeFormEntityValues(client, inputs);
  }
}

/** Replaces the value of an existing row. */
export async function updateFormEntityValue(
  client: Client,
  id: string,
  input: { fieldType: FormFieldType; value: unknown; text?: SealedFormEntityText; updatedAt?: Date }
): Promise<WrittenFormEntityValue> {
  const stored = storedColumns(input.fieldType, input.value, id, input.text);
  const row = await client.formEntityValues.findUniqueOrThrow({
    where: { id },
    select: { id: true, workspaceId: true },
  });
  await runTogether(client, [
    client.formEntityValues.update({
      where: { id },
      data: { ...stored.data, ...(input.updatedAt && { updatedAt: input.updatedAt }) },
      select: { id: true },
    }),
    ...itemOperations(client, row, stored.items),
  ]);
  return row;
}

/** Moves rows to another field, form or version without touching their values. */
export async function updateFormEntityValuePlacement(
  client: Client,
  where: Prisma.FormEntityValuesWhereInput,
  data: { fieldId?: string; formId?: string; version?: number; updatedAt?: Date }
): Promise<{ count: number }> {
  return client.formEntityValues.updateMany({ where, data });
}

/** Deletes rows and their items. */
export async function deleteFormEntityValues(
  client: Client,
  where: Prisma.FormEntityValuesWhereInput
): Promise<{ count: number }> {
  const rows = await client.formEntityValues.findMany({ where, select: { id: true } });
  if (rows.length === 0) return { count: 0 };
  const ids = rows.map((row) => row.id);
  const [, result] = (await runTogether(client, [
    client.formEntityValueItems.deleteMany({ where: { valueId: { in: ids } } }),
    client.formEntityValues.deleteMany({ where: { id: { in: ids } } }),
  ])) as [unknown, { count: number }];
  return result;
}

type FindArgs = {
  where: Prisma.FormEntityValuesWhereInput;
  orderBy?:
    | Prisma.FormEntityValuesOrderByWithRelationInput
    | Prisma.FormEntityValuesOrderByWithRelationInput[];
  take?: number;
  skip?: number;
  distinct?: Prisma.FormEntityValuesScalarFieldEnum[];
};

/** Reads values; each record carries `value` in the shape callers work with. */
export async function findFormEntityValues(
  client: Client,
  args: FindArgs
): Promise<FormEntityValueRecord[]> {
  const rows = await client.formEntityValues.findMany({ ...args, select: RECORD_SELECT });
  return rows.map(toRecord);
}

export async function findFormEntityValue(
  client: Client,
  args: FindArgs
): Promise<FormEntityValueRecord | null> {
  const row = await client.formEntityValues.findFirst({ ...args, select: RECORD_SELECT });
  return row ? toRecord(row) : null;
}

/**
 * Each value's stored columns as they are, for tickets' metrics: the typed columns, the text hash
 * and the items in the order they were added. Read for every value of the given tickets.
 */
export function findTicketFormEntityValueColumns(client: Client, ticketIds: string[]) {
  return client.formEntityValues.findMany({
    where: { entityId: { in: ticketIds }, entityType: 'TICKET' },
    select: {
      id: true,
      entityId: true,
      fieldId: true,
      updatedAt: true,
      textValue: true,
      textHash: true,
      plainValue: true,
      numberValue: true,
      boolValue: true,
      dateValue: true,
      items: { select: { id: true, item: true, createdAt: true } },
    },
  });
}

/** The text of the given values, by id. */
export function findFormEntityValueTexts(client: Client, ids: string[]) {
  return client.formEntityValues.findMany({
    where: { id: { in: ids } },
    select: { id: true, textValue: true },
  });
}

/** Counts rows; no values are read. */
export async function countFormEntityValues(
  client: Client,
  where: Prisma.FormEntityValuesWhereInput
): Promise<number> {
  return client.formEntityValues.count({ where });
}

/** Reads rows without their values, for callers that only need ids, entity ids or versions. */
export async function findFormEntityValueKeys(
  client: Client,
  args: FindArgs
): Promise<FormEntityValueKeyRecord[]> {
  return client.formEntityValues.findMany({ ...args, select: KEY_SELECT });
}

/** One distinct stored value and how many rows hold it: plain, or a STRING text (sealed) with its hash. */
export type FormEntityValueCount =
  | { value: string; count: number }
  | { text: UnreadableString; textHash: string; count: number };

/**
 * Every distinct value stored in the matched rows with how many rows hold it, most common
 * first: STRING values grouped by their hash (which already folds case and spaces), each with one
 * of its texts (sealed), the other scalar columns as stored, and MULTI_SELECT/USER items one
 * option each. Each of the three groupings reads at most `groupLimit` groups.
 */
export async function countFormEntityValuesByValue(
  client: Client,
  where: Prisma.FormEntityValuesWhereInput,
  groupLimit: number
): Promise<FormEntityValueCount[]> {
  const [scalarGroups, textGroups, itemGroups] = await Promise.all([
    client.formEntityValues.groupBy({
      by: ['plainValue', 'numberValue', 'boolValue', 'dateValue'],
      where: { AND: [where, { textHash: null }] },
      _count: { id: true },
      orderBy: { _count: { id: 'desc' } },
      take: groupLimit,
    }),
    client.formEntityValues.groupBy({
      by: ['textHash'],
      where: { AND: [where, { textHash: { not: null } }] },
      _count: { id: true },
      orderBy: { _count: { id: 'desc' } },
      take: groupLimit,
    }),
    client.formEntityValueItems.groupBy({
      by: ['item'],
      where: { value: where },
      _count: { id: true },
      orderBy: { _count: { id: 'desc' } },
      take: groupLimit,
    }),
  ]);

  const hashes = textGroups.flatMap((group) => (group.textHash ? [group.textHash] : []));
  const textByHash = new Map<string, UnreadableString>();
  if (hashes.length > 0) {
    const samples = await client.formEntityValues.findMany({
      where: { AND: [where, { textHash: { in: hashes } }] },
      distinct: ['textHash'],
      select: { textHash: true, textValue: true },
    });
    for (const sample of samples) {
      if (sample.textHash && sample.textValue !== null)
        textByHash.set(sample.textHash, sample.textValue);
    }
  }

  const counts: FormEntityValueCount[] = [];
  for (const group of scalarGroups) {
    const value = readFormEntityValue({ ...group, items: [] });
    if (value !== null && !Array.isArray(value))
      counts.push({ value: String(value), count: group._count.id });
  }
  for (const group of textGroups) {
    const text = group.textHash ? textByHash.get(group.textHash) : undefined;
    if (text !== undefined && group.textHash) counts.push({ text, textHash: group.textHash, count: group._count.id });
  }
  for (const group of itemGroups) {
    counts.push({ value: group.item, count: group._count.id });
  }
  return counts.sort((left, right) => right.count - left.count);
}

/**
 * Rows written before the typed columns existed: no typed value, no items, and a non-empty
 * actualFieldValue. Empty values ("", [], JSON null) have nothing to copy, so they are left out.
 */
const toBackfillWhere: Prisma.FormEntityValuesWhereInput = {
  textValue: null,
  textHash: null,
  numberValue: null,
  dateValue: null,
  boolValue: null,
  plainValue: null,
  actualFieldValue: { not: Prisma.DbNull },
  NOT: [
    { actualFieldValue: { equals: Prisma.JsonNull } },
    { actualFieldValue: { equals: '' } },
    { actualFieldValue: { equals: [] } },
  ],
  items: { none: {} },
};

/**
 * The next page of rows the typed-column backfill still has to convert, after `afterId`.
 * Rows it cannot convert stay in this set, so callers page by id rather than re-reading
 * from the start.
 */
export async function findFormEntityValuesToBackfill(
  client: Client,
  args: { afterId: string | null; take: number }
): Promise<
  Array<{
    id: string;
    workspaceId: string;
    fieldId: string;
    updatedAt: Date;
    actualFieldValue: Prisma.JsonValue;
  }>
> {
  return client.formEntityValues.findMany({
    where: { ...toBackfillWhere, ...(args.afterId ? { id: { gt: args.afterId } } : {}) },
    select: { id: true, workspaceId: true, fieldId: true, updatedAt: true, actualFieldValue: true },
    orderBy: { id: 'asc' },
    take: args.take,
  });
}

/** How many rows the typed-column backfill still has to look at, optionally after `afterId`. */
export async function countFormEntityValuesToBackfill(
  client: Client,
  afterId: string | null = null
): Promise<number> {
  return client.formEntityValues.count({
    where: { ...toBackfillWhere, ...(afterId ? { id: { gt: afterId } } : {}) },
  });
}
