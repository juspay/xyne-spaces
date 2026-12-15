/**
 * ACL coverage metric: every query counted as db_query_total{site, category}.
 *
 * - site: where the query is written (`src/services/foo.ts:42`). Read from the call site Prisma
 *   records when the query is called; a stack taken in here would no longer have the caller on
 *   it, because a Prisma query only runs when it is awaited.
 * - category: the scoping the ACL extension applied, written by acl-extension.ts through
 *   setQueryCategory into this query's own stamp. One stamp per query (AsyncLocalStorage), so
 *   concurrent queries of one request each keep their own.
 *
 * Queries the ACL extension runs for its own checks (wrapped in withoutQueryMetrics) are not
 * counted: they are part of the ACL, not an app query path, and the app query they serve is
 * already counted once at its own site.
 *
 * Off unless ENABLE_ACL_QUERY_METRICS (config.otel.aclQueryMetricsEnabled): with it off the
 * extension is not added at all and setQueryCategory finds no stamp.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { config } from '@/config/env';
import { recordDbQuery } from '@/services/otel/aclMetrics';

/**
 * per_table_acl: the table's own ACL filter or create check. workspace_only / org_only: only the
 * workspace / org scope. none: ran with nothing applied. not_checked: never reached the ACL
 * extension (a query on a client below it).
 */
export type QueryCategory = 'per_table_acl' | 'workspace_only' | 'org_only' | 'none' | 'not_checked';

type Stamp = { category: QueryCategory | null };

const stamps = new AsyncLocalStorage<Stamp>();
const unrecorded = new AsyncLocalStorage<true>();

/** Runs `fn` with the queries it starts left out of the metric. */
export function withoutQueryMetrics<R>(fn: () => PromiseLike<R>): Promise<R> {
  if (!config.otel.aclQueryMetricsEnabled) return Promise.resolve(fn());
  return unrecorded.run(true, async () => await fn());
}

/** Records the scoping applied to the current query; the last call wins. No-op when off. */
export function setQueryCategory(category: Exclude<QueryCategory, 'not_checked'>): void {
  const stamp = stamps.getStore();
  if (stamp) stamp.category = category;
}

type CallSite = { getLocation?: () => { fileName?: string | null; lineNumber?: number | null } | null };

const BACKEND = '/apps/backend/';

/** `src/services/foo.ts:42` (or `dist/...js:42` if the stack is not source-mapped). */
function siteOf(callsite: unknown): string {
  try {
    const location = (callsite as CallSite | undefined)?.getLocation?.();
    if (!location?.fileName) return 'unknown';
    const file = location.fileName.replace(/^file:\/\//, '');
    const at = file.lastIndexOf(BACKEND);
    return `${at >= 0 ? file.slice(at + BACKEND.length) : file}:${location.lineNumber ?? 0}`;
  } catch {
    return 'unknown';
  }
}

type QueryParams = {
  args: unknown;
  query: (args: unknown) => Promise<unknown>;
  __internalParams?: { callsite?: unknown };
};

type Extendable = { $extends(extension: unknown): unknown };

/**
 * `client` with every query (model operations and raw) counted. Add it right before the ACL
 * extension, so the stamp exists while the ACL extension decides. Returns `client` unchanged when
 * the metric is off.
 */
export function withQueryMetrics<T>(client: T): T {
  if (!config.otel.aclQueryMetricsEnabled) return client;
  return (client as unknown as Extendable).$extends({
    name: 'acl-query-metrics',
    query: {
      $allOperations({ args, query, __internalParams }: QueryParams) {
        if (unrecorded.getStore()) {
          // Its own stamp, so a category set while it runs cannot land on the query it serves.
          // Awaited inside run: a Prisma query only starts when awaited.
          return stamps.run({ category: null }, async () => await query(args));
        }
        const stamp: Stamp = { category: null };
        return stamps.run(stamp, async () => {
          const result = await query(args);
          try {
            recordDbQuery({ site: siteOf(__internalParams?.callsite), category: stamp.category ?? 'not_checked' });
          } catch {
            // The metric never fails a query.
          }
          return result;
        });
      },
    },
  }) as T;
}
