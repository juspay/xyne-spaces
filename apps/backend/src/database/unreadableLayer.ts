/**
 * The database boundary for sealed columns (SEALED_COLUMNS), as unreadableTransaction is for Zero
 * mutators. Two parts, both driven by the list, both installed on the base client in client.ts
 * before anything else, so every client made from it (the extended `db`, the ACL layer's
 * transaction clients, the read replica) has them:
 *
 * - read, `unreadableReads` (a result extension): every row read, nested `include` / `select`
 *   rows too, has its sealed columns as `UnreadableString` (null stays null), and the client's
 *   read types say so. Prisma applies result extensions after every query extension has
 *   returned, so the box holds what the encryption extension returned.
 * - write, `installUnreadableWrites` (a `$use` middleware): every create / update / upsert, nested
 *   relation writes too, has each `UnreadableString` replaced by the value it holds (unwrapColumns,
 *   the one place that unwraps). A box in a column that is not sealed, or inside a JSON value, is
 *   refused. Not a query extension: Prisma copies the args into plain objects before each query
 *   extension, and the copy of a box is `{}`. Middleware gets the args as the caller passed them,
 *   before every query extension, so encryption gets the text.
 *
 * Raw SQL queries are not models and pass through untouched.
 */
import { Prisma, type PrismaClient } from '@prisma/client';
import { UnreadableString } from '@xyne/spec';
import { unwrapColumns } from '@/zero/unreadableTransaction';
import { openForPrismaWrite } from '@xyne/spec';
import { recordApiReadWrapped } from '@/services/otel/apiMetrics';
import { SEALED_COLUMNS, SEALED_ON_ROW, type SealedColumn, type SealedModel, boxableColumnsOf } from './sealedColumns';

type Scalars<M extends Prisma.ModelName> = Prisma.TypeMap['model'][M]['payload']['scalars'];

/** A sealed column's read type: the box, keeping the column's null. */
type Sealed<V> = UnreadableString | Extract<V, null>;

/** The result extension, typed per model so the client's read types change with it. */
type OnRowHooks = {
  [M in keyof typeof SEALED_ON_ROW as Uncapitalize<M>]: {
    [C in (typeof SEALED_ON_ROW)[M]['column']]: {
      needs: { [K in C | keyof (typeof SEALED_ON_ROW)[M]['when']]: true };
      compute: (row: { [K in C | keyof (typeof SEALED_ON_ROW)[M]['when']]: Scalars<M>[K & keyof Scalars<M>] }) =>
        Scalars<M>[C & keyof Scalars<M>] | UnreadableString;
    };
  };
};

type ReadHooks = OnRowHooks & {
  [M in SealedModel as Uncapitalize<M>]: {
    [C in SealedColumn<M>]: {
      needs: { [K in C]: true };
      compute: (row: { [K in C]: Scalars<M>[K & keyof Scalars<M>] }) => Sealed<Scalars<M>[C & keyof Scalars<M>]>;
    };
  };
};

/**
 * The column's box. A value that is already one is kept: Prisma runs a result extension once per
 * client it is installed on, and a client extended from an extended client (the ACL layer's
 * transaction clients) can run it again on the row it already computed. A box inside a box
 * would not open (reveal gives the inner box), so compose and the response would fail on it.
 */
function seal(value: string | UnreadableString | null, model: string, column: string): UnreadableString | null {
  if (value === null || value === undefined) return value;
  if (value instanceof UnreadableString) return value;
  recordApiReadWrapped(model, column);
  return UnreadableString.make(value);
}

function readHooks(): ReadHooks {
  const hooks: Record<string, Record<string, unknown>> = {};
  for (const [model, columns] of Object.entries(SEALED_COLUMNS)) {
    hooks[model.charAt(0).toLowerCase() + model.slice(1)] = Object.fromEntries(
      columns.map((column: string) => [
        column,
        { needs: { [column]: true }, compute: (row: Record<string, string | null>) => seal(row[column], model, column) },
      ]),
    );
  }
  for (const [model, { column, when }] of Object.entries(SEALED_ON_ROW)) {
    const key = model.charAt(0).toLowerCase() + model.slice(1);
    hooks[key] = {
      ...hooks[key],
      [column]: {
        needs: { [column]: true, ...Object.fromEntries(Object.keys(when).map((field) => [field, true])) },
        compute: (row: Record<string, unknown>) => {
          const sealedRow = Object.entries(when).every(([field, value]) => row[field] === value);
          const stored = row[column];
          return sealedRow && typeof stored === 'string' ? seal(stored, model, column) : stored;
        },
      },
    };
  }
  return hooks as unknown as ReadHooks;
}

type Data = Record<string, unknown>;
type Model = (typeof Prisma.dmmf.datamodel.models)[number];

const MODELS: ReadonlyMap<string, Model> = new Map(Prisma.dmmf.datamodel.models.map((model) => [model.name, model]));

/** The operations whose args carry values to write. */
const WRITE_OPERATIONS = new Set(['create', 'createMany', 'createManyAndReturn', 'update', 'updateMany', 'updateManyAndReturn', 'upsert']);

const isData = (value: unknown): value is Data => !!value && typeof value === 'object' && !Array.isArray(value);

const each = (value: unknown, fn: (item: unknown) => unknown): unknown => (Array.isArray(value) ? value.map(fn) : fn(value));

/** `{ set: box }` on a sealed column (Prisma's update form) as the box, so it is unwrapped like one. */
function withoutSet(columns: ReadonlySet<string>, data: Data): Data {
  let out = data;
  for (const column of columns) {
    const value = data[column];
    if (isData(value) && Object.keys(value).length === 1 && value.set instanceof UnreadableString) {
      if (out === data) out = { ...data };
      out[column] = value.set;
    }
  }
  return out;
}

/** One record of `modelName`: its nested relation writes, then its own columns, unwrapped. */
function unwrapRecord(modelName: string, data: unknown): unknown {
  const model = MODELS.get(modelName);
  if (!model || !isData(data)) return data;
  let record = data;
  for (const field of model.fields) {
    if (field.kind !== 'object' || !(field.name in data)) continue;
    const nested = unwrapRelationWrite(field.type, data[field.name]);
    if (nested !== data[field.name]) {
      if (record === data) record = { ...data };
      record[field.name] = nested;
    }
  }
  const columns = boxableColumnsOf(modelName);
  return unwrapColumns(modelName, columns, withoutSet(columns, record), openForPrismaWrite);
}

/** A nested relation write: `{ create, createMany, connectOrCreate, update, updateMany, upsert, ... }`. */
function unwrapRelationWrite(modelName: string, ops: unknown): unknown {
  if (!isData(ops)) return ops;
  const out: Data = { ...ops };
  const records = (data: unknown) => each(data, (item) => unwrapRecord(modelName, item));
  const inField = (field: string) => (item: unknown) => (isData(item) && field in item ? { ...item, [field]: records(item[field]) } : item);

  if ('create' in ops) out.create = records(ops.create);
  if ('createMany' in ops) out.createMany = inField('data')(ops.createMany);
  if ('connectOrCreate' in ops) out.connectOrCreate = each(ops.connectOrCreate, inField('create'));
  // To-many: `{ where, data }` items. To-one: the data itself, or `{ where?, data }`.
  if ('update' in ops) {
    out.update = each(ops.update, (item) => (isData(item) && isData(item.data) ? inField('data')(item) : records(item)));
  }
  if ('updateMany' in ops) out.updateMany = each(ops.updateMany, inField('data'));
  if ('upsert' in ops) out.upsert = each(ops.upsert, (item) => inField('update')(inField('create')(item)));
  return out;
}

/** A write's args with every UnreadableString replaced by the value it holds; other args as they are. */
export function unwrapWriteArgs(modelName: string, operation: string, args: unknown): unknown {
  if (!WRITE_OPERATIONS.has(operation) || !isData(args)) return args;
  const records = (data: unknown) => each(data, (item) => unwrapRecord(modelName, item));
  if (operation === 'upsert') return { ...args, create: records(args.create), update: records(args.update) };
  return { ...args, data: records(args.data) };
}

/** The read part: apply with `$extends` before every other extension. */
export const unreadableReads = Prisma.defineExtension({
  name: 'unreadable-reads',
  result: readHooks(),
});

/**
 * The write part: register on the base client before every other middleware, so they too see
 * the text. Middleware runs for every client extended from this one.
 */
export function installUnreadableWrites(client: PrismaClient): void {
  client.$use(async (params, next) => {
    if (params.model) params.args = unwrapWriteArgs(params.model, params.action, params.args);
    return next(params);
  });
}
