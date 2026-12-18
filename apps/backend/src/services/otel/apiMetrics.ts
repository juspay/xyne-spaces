import { AsyncLocalStorage } from 'async_hooks';
import type { DerivedFacts } from '@xyne/spec';
import {
  getApiAnswers,
  getApiBodyForm,
  getApiComposeErrors,
  getApiComposed,
  getApiContractApplied,
  getApiEgress,
  getApiFactsDerived,
  getApiFactsErrors,
  getApiStorageWrites,
  getApiUnreadableWrapped,
} from './cryptoMetrics';
import { activeMutatorName } from '@/zero/zeroMetrics';

/**
 * Metrics of unreadable values outside Zero mutators, the counterpart of zero/zeroMetrics.ts:
 * typed REST routes, Prisma reads and writes, and background work. Each is a count labelled with
 * `route`: the typed route running now (its contract key, `POST /api/v1/...`), `mutator <name>`
 * for Prisma use inside a Zero mutator, or `background` (workers, post-commit jobs, adapters).
 *
 * - `api_contract_applied`: a typed route ran its handler with a request contract;
 * - `api_facts_derived`: a value facts were derived from (`side` body or db_read, `source`
 *   local or enc-rust); `api_facts_errors` when that failed;
 * - `api_unreadable_wrapped`: a value turned into an UnreadableString (body, or a Prisma read);
 * - `api_storage_writes`: an encrypted column written through Prisma, encrypted at rest
 *   (`dek_at_rest`) or written already encrypted (`dek_passthrough`);
 * - `api_composed` / `api_compose_errors`: values built by a compose template;
 * - `api_body_form`: a request field refused because its form does not match the contract;
 * - `api_answers`: what the answer step did with stored ciphertext in an answer;
 * - `api_egress`: a request with sealed values sent out (gateway, direct or in-cluster).
 *
 * The body has no table: its `table` is `body` and `column` the body field.
 */

export type ApiSide = 'body' | 'db_read';
export type ApiSource = 'local' | 'enc-rust';
export type ApiStorageMode = 'dek_at_rest' | 'dek_passthrough';
export type ApiAnswerResult = 'converted' | 'no_key' | 'error' | 'as_stored' | 'nothing_stored' | 'off';
export type ApiBodyFormReason = 'ciphertext_in_plain' | 'plaintext_in_encrypted';

const BODY_TABLE = 'body';
const routeContext = new AsyncLocalStorage<string>();

/** Runs `fn` with `route` (a typed route's contract key) as the route its counts are labelled with. */
export function runWithRoute<T>(route: string, fn: () => T): T {
  return routeContext.run(route, fn);
}

/** The `route` label now: the typed route, the Zero mutator, or `background`. */
export function currentRouteLabel(): string {
  const route = routeContext.getStore();
  if (route) return route;
  const mutator = activeMutatorName();
  return mutator ? `mutator ${mutator}` : 'background';
}

/** The fields of `derived` with at least one fact: what facts were derived from. */
export function fieldsWithFacts(derived: DerivedFacts | undefined): string[] {
  // A nested field's facts are filed per element (`values[0].textValue`); counted under its path.
  return Object.entries(derived?.fields ?? {}).flatMap(([field, facts]) =>
    Object.keys(facts).length > 0 ? [field.replace(/\[\d+\]/g, '[]')] : [],
  );
}

/** Adds one per entry of `columns`, labelled with its column. */
function addPerColumn(
  counter: ReturnType<typeof getApiFactsDerived>,
  labels: Record<string, string>,
  columns: readonly string[],
): void {
  const counts = new Map<string, number>();
  for (const column of columns) counts.set(column, (counts.get(column) ?? 0) + 1);
  for (const [column, count] of counts) counter.add(count, { ...labels, column });
}

export function recordApiContractApplied(): void {
  getApiContractApplied().add(1, { route: currentRouteLabel() });
}

/** `columns`: one entry per value facts were derived from (a column repeats per row). */
export function recordApiFactsDerived(input: { side: ApiSide; source: ApiSource; table?: string; columns: readonly string[] }): void {
  addPerColumn(
    getApiFactsDerived(),
    { route: currentRouteLabel(), side: input.side, source: input.source, table: input.table ?? BODY_TABLE },
    input.columns,
  );
}

export function recordApiFactsError(input: { side: ApiSide; source: ApiSource }): void {
  getApiFactsErrors().add(1, { route: currentRouteLabel(), side: input.side, source: input.source });
}

/** Body fields wrapped in UnreadableString for the handler. */
export function recordApiBodyWrapped(columns: readonly string[]): void {
  addPerColumn(getApiUnreadableWrapped(), { route: currentRouteLabel(), side: 'body', table: BODY_TABLE }, columns);
}

/**
 * Prisma reads box every sealed value of every row, one call per value: counted per route, model
 * and column here and added once per tick, so a read of many rows is a few counter calls.
 */
const pendingReads = new Map<string, { route: string; table: string; column: string; count: number }>();
let flushQueued = false;

export function recordApiReadWrapped(table: string, column: string): void {
  const route = currentRouteLabel();
  const key = `${route}\u0000${table}\u0000${column}`;
  const entry = pendingReads.get(key);
  if (entry) entry.count += 1;
  else pendingReads.set(key, { route, table, column, count: 1 });
  if (!flushQueued) {
    flushQueued = true;
    setImmediate(flushReadWrapped);
  }
}

function flushReadWrapped(): void {
  flushQueued = false;
  const counter = getApiUnreadableWrapped();
  for (const { route, table, column, count } of pendingReads.values()) {
    counter.add(count, { route, side: 'db_read', table, column });
  }
  pendingReads.clear();
}

/** `columns`: the encrypted columns of one Prisma write of `table` (the model), stored as `mode`. */
export function recordApiStorageWrites(table: string, mode: ApiStorageMode, columns: readonly string[]): void {
  addPerColumn(getApiStorageWrites(), { route: currentRouteLabel(), table, mode }, columns);
}

/** `unchanged`: one entry per value built by `template`, whether it equalled the stored one. */
export function recordApiComposed(input: { template: string; source: ApiSource; unchanged: readonly boolean[] }): void {
  const route = currentRouteLabel();
  const unchanged = input.unchanged.filter(Boolean).length;
  const changed = input.unchanged.length - unchanged;
  if (changed > 0) getApiComposed().add(changed, { route, template: input.template, source: input.source, result: 'changed' });
  if (unchanged > 0) getApiComposed().add(unchanged, { route, template: input.template, source: input.source, result: 'unchanged' });
}

export function recordApiComposeError(input: { template: string; source: ApiSource }): void {
  getApiComposeErrors().add(1, { route: currentRouteLabel(), template: input.template, source: input.source });
}

export function recordApiBodyForm(field: string, reason: ApiBodyFormReason): void {
  getApiBodyForm().add(1, { route: currentRouteLabel(), field, reason });
}

export function recordApiAnswer(result: ApiAnswerResult): void {
  getApiAnswers().add(1, { route: currentRouteLabel(), result });
}

export function recordApiEgress(input: { operation: string; via: 'gateway' | 'direct' | 'in_cluster'; status: 'ok' | 'error' }): void {
  getApiEgress().add(1, { route: currentRouteLabel(), operation: input.operation, via: input.via, status: input.status });
}
