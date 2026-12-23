import { Prisma } from '@prisma/client';
import type { EncryptedTableConfig } from '@xyne/shared';
import type { z } from 'zod';
import {
  UNREADABLE_PRISMA_COLUMNS as CONTRACT_UNREADABLE_PRISMA_COLUMNS,
  UNREADABLE_PRISMA_JSON_COLUMNS as CONTRACT_UNREADABLE_PRISMA_JSON_COLUMNS,
  declaredStoredPaths,
  isStoredPath,
  storedPaths,
  type StoredPaths,
} from '@xyne/spec';
import { UNREADABLE_ZERO_COLUMNS, UNREADABLE_ZERO_JSON_COLUMNS } from '@/zero/unreadableColumns';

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

/** The columns of model `M` strings can be encrypted inside: `Json` / `Json?`, and `String[]`. */
export type NestedField<M extends Prisma.ModelName> = {
  [K in keyof Scalars<M>]-?: Prisma.JsonValue extends Scalars<M>[K] ? K : string[] extends Scalars<M>[K] ? (Scalars<M>[K] extends readonly string[] ? K : never) : never;
}[keyof Scalars<M>] &
  string;

type ShapeKeys<S> = S extends { shape: infer Shape } ? keyof Shape : never;

/** `L` (UNREADABLE_PRISMA_JSON_COLUMNS) as long as every model is one and every column one of its NestedField. */
type CheckedJsonColumns<L> = {
  readonly [M in keyof L]: M extends Prisma.ModelName
    ? [Exclude<ShapeKeys<L[M]>, NestedField<M>>] extends [never]
      ? L[M]
      : `${M}: ${Exclude<ShapeKeys<L[M]>, NestedField<M>> & string} is not a Json or String[] column`
    : `${M & string} is not a Prisma model`;
};

/**
 * Per Prisma model, the schema of its Json and text[] columns with unreadable strings inside: the
 * list is in @xyne/spec (core/columns.ts); checked here against the Prisma models: a model that
 * does not exist, or a column that is not a Json or String[] one, is a compile error.
 */
export const UNREADABLE_PRISMA_JSON_COLUMNS = CONTRACT_UNREADABLE_PRISMA_JSON_COLUMNS satisfies CheckedJsonColumns<typeof CONTRACT_UNREADABLE_PRISMA_JSON_COLUMNS>;

const NO_PATHS: StoredPaths = new Map();

/** Model name → what its schema declares (UNREADABLE_PRISMA_JSON_COLUMNS). Built once. */
const DECLARED = new Map(
  Object.entries(UNREADABLE_PRISMA_JSON_COLUMNS as Readonly<Record<string, z.ZodObject>>).map(([model, schema]) => [model, declaredStoredPaths(schema)]),
);
const DECLARED_BY_MODEL: ReadonlyMap<string, StoredPaths> = new Map(
  [...DECLARED].map(([model, { paths }]) => [model, storedPaths(paths.filter(isStoredPath))]),
);

/** The paths `model` declares may hold an unreadable string, by column; none for a model with none. */
export function declaredPathsOf(model: string): StoredPaths {
  return DECLARED_BY_MODEL.get(model) ?? NO_PATHS;
}

/** declaredPathsOf for a database table (a Zero table has its table's name). */
export function declaredPathsOfTable(table: string): StoredPaths {
  const model = MODEL_BY_TABLE.get(table);
  return model ? declaredPathsOf(model) : NO_PATHS;
}

/**
 * Where UNREADABLE_PRISMA_COLUMNS misses a column another list says is unreadable: every column of
 * UNREADABLE_ZERO_COLUMNS (Zero) and of `encryptedFields` (what is encrypted at rest, by table
 * name) must be in it. Likewise a path `encryptedFields` lists must be one the table's
 * UNREADABLE_PRISMA_JSON_COLUMNS schema declares. Empty when they agree.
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
  for (const [table, config] of Object.entries(encryptedFields)) {
    check('encrypted fields', table, config.fields.filter((field) => !isStoredPath(field)));
    const model = MODEL_BY_TABLE.get(table) ?? '';
    const declared = new Set(DECLARED.get(model)?.paths ?? []);
    for (const field of config.fields.filter(isStoredPath)) {
      if (!declared.has(field)) problems.push(`encrypted fields: ${table}.${field} is not declared in UNREADABLE_PRISMA_JSON_COLUMNS.${model}`);
    }
  }
  // Zero's types come from its own list, its reads and writes from the model's: they must be the same.
  for (const [table, schema] of Object.entries(UNREADABLE_ZERO_JSON_COLUMNS as Readonly<Record<string, z.ZodObject>>)) {
    const model = MODEL_BY_TABLE.get(table);
    if (!model || (UNREADABLE_PRISMA_JSON_COLUMNS as Readonly<Record<string, z.ZodObject>>)[model] !== schema) {
      problems.push(`UNREADABLE_ZERO_JSON_COLUMNS: ${table} has not the schema UNREADABLE_PRISMA_JSON_COLUMNS has for its model`);
    }
  }
  for (const [model, { paths, problems: unnamed }] of DECLARED) {
    const fields = Prisma.dmmf.datamodel.models.find(({ name }) => name === model)?.fields;
    for (const problem of unnamed) problems.push(`UNREADABLE_PRISMA_JSON_COLUMNS: ${model}.${problem}`);
    for (const path of paths.filter((field) => !isStoredPath(field))) {
      problems.push(`UNREADABLE_PRISMA_JSON_COLUMNS: ${model}.${path} is unreadable whole: list it in UNREADABLE_PRISMA_COLUMNS`);
    }
    for (const column of declaredPathsOf(model).keys()) {
      if (unreadablePrismaColumnsOf(model).has(column)) problems.push(`UNREADABLE_PRISMA_JSON_COLUMNS: ${model}.${column} is in UNREADABLE_PRISMA_COLUMNS, unreadable whole`);
      const field = fields?.find(({ name }) => name === column);
      if (!field) problems.push(`UNREADABLE_PRISMA_JSON_COLUMNS: ${model}.${column} is not a column`);
    }
  }
  return problems;
}
