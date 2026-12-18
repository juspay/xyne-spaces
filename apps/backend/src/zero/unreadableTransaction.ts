import type {
  DefaultSchema,
  DefaultWrappedTransaction,
  DeleteID,
  HumanReadable,
  InsertValue,
  Query,
  RunOptions,
  Transaction,
  UpdateValue,
  UpsertValue,
} from '@rocicorp/zero';
import { isCiphertextValue } from '@xyne/shared';
import { UnreadableString, mapUnreadableText, openForZeroWrite, type Door, type StoredJsonRule } from '@xyne/spec';
import type { DerivedSpec, FieldDerived, FieldFacts } from '@xyne/spec';
import { type UnreadableJsonValue, type UnreadableColumn, type UnreadableJsonColumn, unreadableColumnsOf } from './unreadableColumns';
import { recordUnreadableWrapped } from './zeroMetrics';
import { deriveFactsFor } from '@/services/encryption/facts';
import { unreadableJsonOfTable } from '@/database/unreadablePrismaColumns';

type Tx = Transaction<DefaultSchema, DefaultWrappedTransaction>;
type TableName = keyof DefaultSchema['tables'] & string;

type Unreadable<V> = UnreadableString | Extract<V, null | undefined>;

/** A JSON column `V` with its sealed text as boxes. One kept as text is the string it is, its text still ciphertext. */
type UnreadableJson<V> = [Exclude<V, null | undefined>] extends [string] ? V : UnreadableJsonValue | Extract<V, null | undefined>;

/** Row `R` of table `T` with its unreadable columns as `UnreadableString`, and the text sealed inside its JSON columns. */
type UnreadableRow<T, R> = {
  [K in keyof R]: K extends UnreadableColumn<T> ? Unreadable<R[K]> : K extends UnreadableJsonColumn<T> ? UnreadableJson<R[K]> : R[K];
};

/** What `run` returns for table `T`: an array of rows, or one row or `undefined` for `.one()`. */
export type UnreadableResult<T, R> = R extends undefined
  ? R
  : R extends readonly (infer E)[]
    ? UnreadableRow<T, E>[]
    : UnreadableRow<T, R>;

/**
 * The facts a `tx.read` asks for, per unreadable column of table `T`, in the same form as a
 * contract's `sourceToDerived`: `{ content: { textIsEmpty: derive.textIsEmpty } }`.
 */
export type ReadFactsSpec<T> = { readonly [C in UnreadableColumn<T>]?: DerivedSpec };

/** `S`, with any key that is not an unreadable column of `T` a compile error. */
type OnlyUnreadableColumns<T, S> = S & { readonly [K in Exclude<keyof S, UnreadableColumn<T>>]: never };

/**
 * One row read with `tx.read`: the row (unreadable columns wrapped) and, per column, the facts
 * asked for. A column's facts are absent when it is null.
 */
type RowWithFacts<T, R, S> = { row: UnreadableRow<T, R>; facts: { [C in keyof S]?: FieldDerived<S, C> } };

/** What `tx.read` returns: like `run`, with each row as `{ row, facts }`. */
export type ReadResult<T, R, S> = R extends undefined
  ? R
  : R extends readonly (infer E)[]
    ? RowWithFacts<T, E, S>[]
    : RowWithFacts<T, R, S>;

/** A write's value for table `T`: its unreadable columns also take `UnreadableString`. */
type AcceptUnreadable<T, V> = {
  [K in keyof V]: K extends UnreadableColumn<T> ? V[K] | UnreadableString : K extends UnreadableJsonColumn<T> ? V[K] | UnreadableJson<V[K]> : V[K];
};

/** `tx.mutate` where the unreadable columns can be written as they were read or received. */
type UnreadableMutate = {
  [T in TableName]: {
    insert(value: AcceptUnreadable<T, InsertValue<DefaultSchema['tables'][T]>>): Promise<void>;
    upsert(value: AcceptUnreadable<T, UpsertValue<DefaultSchema['tables'][T]>>): Promise<void>;
    update(value: AcceptUnreadable<T, UpdateValue<DefaultSchema['tables'][T]>>): Promise<void>;
    delete(id: DeleteID<DefaultSchema['tables'][T]>): Promise<void>;
  };
};

/**
 * The transaction a mutator defined with defineContractMutator gets: the same as Zero's,
 * except
 *
 * - `run` returns the table's unreadable columns (UNREADABLE_ZERO_COLUMNS) as `UnreadableString`, and
 *   so the unreadable text inside its JSON columns (UNREADABLE_ZERO_JSON_COLUMNS);
 * - `read(query, facts)` does the same and also returns the facts asked for from those
 *   columns, so the body decides on facts instead of the text;
 * - `mutate` takes an `UnreadableString` for those columns and stores the value it holds;
 * - the deprecated `tx.query`, which would read them plainly, is not there;
 * - a query whose `.related()` reaches a table with unreadable columns is refused: those
 *   nested rows would come back plain. Read that table with its own `tx.read` / `tx.run`.
 */
export type UnreadableTransaction = Tx extends infer X
  ? X extends unknown
    ? Omit<X, 'run' | 'query' | 'mutate'> & {
        mutate: UnreadableMutate;
        run<TTable extends TableName, TReturn>(
          query: Query<TTable, DefaultSchema, TReturn>,
          options?: RunOptions,
        ): Promise<UnreadableResult<TTable, HumanReadable<TReturn>>>;
        read<TTable extends TableName, TReturn, const S extends ReadFactsSpec<TTable>>(
          query: Query<TTable, DefaultSchema, TReturn>,
          facts: OnlyUnreadableColumns<TTable, S>,
          options?: RunOptions,
        ): Promise<ReadResult<TTable, HumanReadable<TReturn>, S>>;
      }
    : never
  : never;

/** A helper that mutators and code holding the raw transaction (the ACL layer) both call takes either. */
export type AnyTransaction = Tx | UnreadableTransaction;

/** Wraps `row`'s unreadable columns; adds each column it wrapped to `wrappedColumns`. */
function wrapRow(table: string, columns: readonly string[], row: unknown, wrappedColumns: string[]): unknown {
  if (!row || typeof row !== 'object') return row;
  const record = row as Record<string, unknown>;
  for (const [column, value] of Object.entries(record)) {
    // Ciphertext in a column not listed: the list is behind the database. Fail here, not
    // later where the value would be used as text.
    if (isCiphertextValue(value) && !columns.includes(column)) {
      throw new Error(`${table}.${column} holds ciphertext but is not in UNREADABLE_COLUMNS`);
    }
  }
  const json = unreadableJsonOfTable(table);
  if (columns.length === 0 && json.columns.size === 0) return row;
  const wrapped = { ...record };
  for (const column of json.columns) {
    // A JSON column kept as text stays a string, its sealed text still ciphertext inside.
    if (typeof wrapped[column] !== 'object') continue;
    const unreadable = mapUnreadableText(json, column, wrapped[column], (text) => (text instanceof UnreadableString ? text : UnreadableString.make(text)));
    if (unreadable !== wrapped[column]) wrappedColumns.push(column);
    wrapped[column] = unreadable;
  }
  for (const column of columns) {
    const value = wrapped[column];
    if (value !== undefined && value !== null) {
      wrapped[column] = UnreadableString.make(value as string);
      wrappedColumns.push(column);
    }
  }
  return wrapped;
}

type QueryAst = { table: string; related?: readonly { subquery: QueryAst }[] };

/** Throws if `.related()` anywhere in the query reaches a table with unreadable columns. */
function assertNoUnreadableRelated(ast: QueryAst): void {
  for (const { subquery } of ast.related ?? []) {
    if (unreadableColumnsOf(subquery.table).length > 0 || unreadableJsonOfTable(subquery.table).columns.size > 0) {
      throw new Error(
        `${ast.table}.related(...) reaches ${subquery.table}, which has unreadable columns; ` +
          `read ${subquery.table} with its own tx.read / tx.run instead`,
      );
    }
    assertNoUnreadableRelated(subquery);
  }
}

/**
 * A write's value with each `UnreadableString` replaced by the value it holds, right before it
 * goes to the database. This module is the one place that unwraps one. An `UnreadableString`
 * in a column that is not unreadable, or nested inside any value (a JSON column), would store
 * the value where it is not expected: refused.
 */
/** Where inside `value` (a nested object or array) an `UnreadableString` sits, if anywhere. */
function nestedUnreadablePath(value: unknown, path: string, seen = new Set<object>()): string | undefined {
  if (!value || typeof value !== 'object' || seen.has(value)) return undefined;
  if (value instanceof UnreadableString) return path;
  seen.add(value);
  for (const [key, child] of Object.entries(value)) {
    const found = nestedUnreadablePath(child, `${path}.${key}`, seen);
    if (found) return found;
  }
  return undefined;
}

/**
 * `value` (a row about to be written to `table`) with each UnreadableString as the value it
 * holds: the write boundary. Only `table`'s unreadable columns may hold one; one nested in a
 * value is refused (it would be stored as "<redacted>"). tx.mutate uses it, and so do the REST
 * paths that save through conversationService (the Xyne Apps bot messages).
 */
export function unwrapForWrite(table: string, value: unknown): unknown {
  return unwrapColumns(table, new Set(unreadableColumnsOf(table)), value, openForZeroWrite, unreadableJsonOfTable(table));
}

/**
 * unwrapForWrite's rule for any list: `value` (one record about to be written; `name`, its table
 * or model, is for errors) with each UnreadableString in `columns` replaced by the value it holds.
 * The Prisma unreadableLayer (database/unreadableLayer.ts) calls it with UNREADABLE_PRISMA_COLUMNS, so this
 * module stays the one place that unwraps; `open` is the door of the write (@xyne/spec). `json` is
 * the rule of the JSON columns with unreadable text: an UnreadableString there is unwrapped in place,
 * and one where the rule says plaintext, or in any other JSON value, is still refused.
 */
export function unwrapColumns(
  name: string,
  columns: ReadonlySet<string>,
  value: unknown,
  open: Door,
  json?: StoredJsonRule,
): unknown {
  if (!value || typeof value !== 'object') return value;
  let unwrapped: Record<string, unknown> | undefined;
  for (const [column, written] of Object.entries(value as Record<string, unknown>)) {
    let field = written;
    if (json?.columns.has(column)) {
      field = mapUnreadableText(json, column, written, (text) => (text instanceof UnreadableString ? open(text) : text));
      if (field !== written) (unwrapped ??= { ...(value as Record<string, unknown>) })[column] = field;
    }
    if (!(field instanceof UnreadableString)) {
      // Inside a JSON column it would be stored as its toJSON ("<redacted>"), silently.
      const nested = nestedUnreadablePath(field, `${name}.${column}`);
      if (nested) throw new Error(`${nested} is an UnreadableString inside a value; it cannot be stored there`);
      continue;
    }
    if (!columns.has(column)) {
      throw new Error(`${name}.${column} is not an unreadable column; it cannot be written from an UnreadableString`);
    }
    unwrapped ??= { ...(value as Record<string, unknown>) };
    unwrapped[column] = open(field);
  }
  return unwrapped ?? value;
}

/** `tx.mutate` that unwraps unreadable values on insert / upsert / update (see unwrapForWrite). */
function unreadableMutate(mutate: Tx['mutate']): UnreadableMutate {
  return new Proxy(mutate, {
    get(target, table, receiver) {
      const ops = Reflect.get(target, table, receiver) as Record<string, unknown> | undefined;
      if (typeof table !== 'string' || !ops || typeof ops !== 'object') return ops;
      return new Proxy(ops, {
        get(opsTarget, op, opsReceiver) {
          const fn = Reflect.get(opsTarget, op, opsReceiver);
          if (typeof fn !== 'function') return fn;
          if (op === 'insert' || op === 'upsert' || op === 'update') {
            return (value: unknown) => fn.call(opsTarget, unwrapForWrite(table, value));
          }
          return fn.bind(opsTarget);
        },
      });
    },
  }) as unknown as UnreadableMutate;
}

/**
 * The facts `spec` asks for, for each row, read outside a Zero transaction: what tx.read derives, for code that holds
 * rows read straight from the database, such as the search indexer. `table` is the Zero table name (e.g. 'messages').
 */
export function deriveStoredFacts(
  table: string,
  rows: unknown[],
  spec: Record<string, DerivedSpec | undefined>,
  workspaceId: string,
): Promise<Record<string, FieldFacts>[]> {
  return deriveRowFacts(table, rows, spec, workspaceId);
}

/**
 * The facts `spec` asks for, for each row, from the stored values (before they are wrapped).
 * tx.read uses it, and so do the REST paths that save a value they built with compose (the
 * Xyne Apps bot messages: the facts the message insert side effects read).
 * With client encryption on, one encryption-service call for all of them (a value may be
 * workspace-DEK ciphertext); off, extracted here from the plaintext.
 */
export async function deriveRowFacts(
  table: string,
  rows: unknown[],
  spec: Record<string, DerivedSpec | undefined>,
  workspaceId: string,
): Promise<Record<string, FieldFacts>[]> {
  return deriveFactsFor(table, unreadableColumnsOf(table), rows, spec, workspaceId);
}

/** `tx` with unreadable reads: see `UnreadableTransaction`. `workspaceId` owns the rows read. */
export function unreadableTransaction(tx: Tx, workspaceId: string): UnreadableTransaction {
  const tableOf = (query: unknown) => {
    const { ast } = query as { ast: QueryAst };
    assertNoUnreadableRelated(ast);
    return ast.table;
  };
  return new Proxy(tx, {
    get(target, prop, receiver) {
      if (prop === 'run') {
        return async (query: Query<TableName, DefaultSchema, unknown>, options?: RunOptions) => {
          const table = tableOf(query);
          const result: unknown = await target.run(query, options);
          const columns = unreadableColumnsOf(table);
          const wrappedColumns: string[] = [];
          const wrapped = Array.isArray(result)
            ? result.map(row => wrapRow(table, columns, row, wrappedColumns))
            : wrapRow(table, columns, result, wrappedColumns);
          recordUnreadableWrapped({ side: 'db_read', table, columns: wrappedColumns });
          return wrapped;
        };
      }
      if (prop === 'read') {
        return async (
          query: Query<TableName, DefaultSchema, unknown>,
          spec: Record<string, DerivedSpec | undefined>,
          options?: RunOptions,
        ) => {
          const table = tableOf(query);
          const result: unknown = await target.run(query, options);
          if (result === undefined) return undefined;
          const columns = unreadableColumnsOf(table);
          const rows = Array.isArray(result) ? result : [result];
          const facts = await deriveRowFacts(table, rows, spec, workspaceId);
          const wrappedColumns: string[] = [];
          const read = rows.map((row, index) => ({ row: wrapRow(table, columns, row, wrappedColumns), facts: facts[index] }));
          recordUnreadableWrapped({ side: 'db_read', table, columns: wrappedColumns });
          return Array.isArray(result) ? read : read[0];
        };
      }
      if (prop === 'mutate') {
        return unreadableMutate(target.mutate);
      }
      if (prop === 'query') {
        throw new Error('tx.query is not available here; use tx.run(zql.<table>...)');
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as unknown as UnreadableTransaction;
}
