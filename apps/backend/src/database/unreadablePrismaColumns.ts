import { Prisma } from '@prisma/client';
import type { EncryptedTableConfig } from '@xyne/shared';
import { UNREADABLE_PRISMA_COLUMNS as CONTRACT_UNREADABLE_PRISMA_COLUMNS } from '@xyne/spec';
import { UNREADABLE_ZERO_COLUMNS } from '@/zero/unreadableColumns';

type Scalars<M extends Prisma.ModelName> = Prisma.TypeMap['model'][M]['payload']['scalars'];

/** The plain-text columns of model `M` (`String` / `String?`; enums are not plain text). */
export type StringField<M extends Prisma.ModelName> = {
  [K in keyof Scalars<M>]-?: string extends Scalars<M>[K] ? (Scalars<M>[K] extends string | null ? K : never) : never;
}[keyof Scalars<M>] &
  string;

/**
 * Per Prisma model, the columns whose value the backend carries but does not read: the unreadableLayer
 * (unreadableLayer.ts) returns them from `db` as `UnreadableString` and stores the value an
 * `UnreadableString` holds when one is written. Every column not listed is plain text.
 *
 * The list is in @xyne/spec (core/columns.ts); checked here against the Prisma models: a
 * model or column name that does not exist, or a column that is not a `String`, is a compile error.
 *
 * Two lists must stay inside this one (unreadableColumnsProblems checks both):
 * - UNREADABLE_ZERO_COLUMNS (zero/unreadableColumns.ts), the Zero mutators' list;
 * - the encryption service's encrypted_field_configs (what it encrypts at rest).
 */
export const UNREADABLE_PRISMA_COLUMNS = CONTRACT_UNREADABLE_PRISMA_COLUMNS satisfies { readonly [M in Prisma.ModelName]?: readonly StringField<M>[] } & {
  readonly [M in Exclude<keyof typeof CONTRACT_UNREADABLE_PRISMA_COLUMNS, Prisma.ModelName>]: never;
};

export type UnreadablePrismaModel = keyof typeof UNREADABLE_PRISMA_COLUMNS;
export type UnreadablePrismaColumn<M extends UnreadablePrismaModel> = (typeof UNREADABLE_PRISMA_COLUMNS)[M][number];

const NO_COLUMNS: ReadonlySet<string> = new Set();

/** Built once: model name → its sealed columns. */
const UNREADABLE_BY_MODEL: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries(UNREADABLE_PRISMA_COLUMNS).map(([model, columns]) => [model, new Set<string>(columns)]),
);

/** The sealed columns of a Prisma model at runtime; empty for a model with none. */
export function unreadablePrismaColumnsOf(model: string): ReadonlySet<string> {
  return UNREADABLE_BY_MODEL.get(model) ?? NO_COLUMNS;
}

/** The columns a write of `model` may carry a box in: its sealed ones. */
export function boxableColumnsOf(model: string): ReadonlySet<string> {
  return unreadablePrismaColumnsOf(model);
}

const MODEL_BY_TABLE: ReadonlyMap<string, string> = new Map(
  Prisma.dmmf.datamodel.models.map((model) => [model.dbName ?? model.name, model.name]),
);

/**
 * Where UNREADABLE_PRISMA_COLUMNS misses a column another list says is unreadable: every column of
 * UNREADABLE_ZERO_COLUMNS (Zero) and of `encryptedFields` (the encryption service's
 * encrypted_field_configs, by table name) must be in it. Empty when they agree.
 */
export function unreadableColumnsProblems(encryptedFields: Record<string, Pick<EncryptedTableConfig, 'fields'>> = {}): string[] {
  const problems: string[] = [];
  const check = (source: string, table: string, columns: readonly string[]) => {
    const model = MODEL_BY_TABLE.get(table);
    if (!model) {
      problems.push(`${source}: table ${table} has no Prisma model`);
      return;
    }
    const sealed = unreadablePrismaColumnsOf(model);
    for (const column of columns) {
      if (!sealed.has(column)) problems.push(`${source}: ${table}.${column} is not in UNREADABLE_PRISMA_COLUMNS.${model}`);
    }
  };
  for (const [table, columns] of Object.entries(UNREADABLE_ZERO_COLUMNS)) check('UNREADABLE_COLUMNS', table, columns);
  for (const [table, config] of Object.entries(encryptedFields)) check('encrypted_field_configs', table, config.fields);
  return problems;
}
