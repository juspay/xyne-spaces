import { useMemo, useState, createContext, useContext } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useZero } from './useZero.js';
import type { QueryResult, UseQueryOptions } from '@rocicorp/zero/react';
import type {
  QueryRequest,
  QueryResultDetails,
  QueryInternals,
  Schema,
  DefaultSchema,
  DefaultContext,
  PullRow,
  ReadonlyJSONValue,
} from '@rocicorp/zero';
import { useZeroFallbackConfig } from './ZeroFallbackContext.js';

/**
 * Fallback query executor — injected by each app.
 * Calls the backend REST endpoint to execute a Zero query via HTTP.
 */
export type FallbackQueryExecutor = (name: string, args: unknown) => Promise<unknown>;

const FallbackExecutorContext = createContext<FallbackQueryExecutor | null>(null);
export const FallbackExecutorProvider = FallbackExecutorContext.Provider;

export const useFallbackExecutor = (): FallbackQueryExecutor | null => {
  return useContext(FallbackExecutorContext);
};

// The details of a `complete` this hook serves from TanStack's cache; `useQuery` passes them
// through unchanged.
const cachedDetails = new WeakSet<object>();

// When the request behind each query's current rows was sent: they are the server's as of then.
const sentAtByQuery = new Map<string, number>();
const SENT_AT_KEEP = 500;
const noteSent = (queryKey: string, at: number): void => {
  sentAtByQuery.delete(queryKey);
  if (sentAtByQuery.size >= SENT_AT_KEEP) {
    const oldest = sentAtByQuery.keys().next().value;
    if (oldest !== undefined) sentAtByQuery.delete(oldest); // forgotten: counts as cached
  }
  sentAtByQuery.set(queryKey, at);
};

/**
 * True when `result` (from `useQuery`) is the HTTP fallback's cached copy: rows from a request
 * sent before the fallback last started asking (on mount, on new args, or on being re-enabled when
 * Zero drops), or any rows it serves while not asking. TanStack serves that copy as `complete`
 * before its refetch returns, so it can predate rows Zero has delivered since. False for Zero's
 * answers and for requests sent since.
 */
export function isCachedFallbackAnswer(result: readonly [unknown, unknown]): boolean {
  const details = result[1];
  return typeof details === 'object' && details !== null && cachedDetails.has(details);
}

export function useFallbackQuery<
  TTable extends keyof TSchema['tables'] & string,
  TInput extends ReadonlyJSONValue | undefined,
  TOutput extends ReadonlyJSONValue | undefined,
  TSchema extends Schema = DefaultSchema,
  TReturn = PullRow<TTable, TSchema>,
  TContext = DefaultContext,
>(
  query: QueryRequest<TTable, TInput, TOutput, TSchema, TReturn, TContext>,
  options?: UseQueryOptions | boolean,
): QueryResult<TReturn> {
  const enabledOption = typeof options === 'object' ? options?.enabled : options;
  const enabled = enabledOption ?? true;
  const zero = useZero();
  const { pollIntervalMs } = useZeroFallbackConfig();
  const executeFallbackQuery = useFallbackExecutor();

  // If no executor is provided, disable the fallback query entirely
  const effectiveEnabled = enabled && executeFallbackQuery !== null;

  const singular = useMemo(() => {
    const queryInstance = query.query.fn({ ctx: zero.context as TContext, args: query.args });
    const internals = queryInstance as unknown as QueryInternals<TTable, TSchema, TReturn>;
    return internals.format?.singular ?? false;
  }, [query, zero.context]);
  const name = query.query.queryName;
  const args = query.args;

  // Since when this hook has been asking for these args; null while it is not asking.
  const queryKey = JSON.stringify([name, args]);
  const askKey = effectiveEnabled ? queryKey : null;
  const [asked, setAsked] = useState(() => ({ key: askKey, at: Date.now() }));
  if (asked.key !== askKey) setAsked({ key: askKey, at: Date.now() });
  const askedAt = asked.key === askKey ? asked.at : Date.now();

  const {
    data,
    dataUpdatedAt,
    isSuccess,
    isError,
    error,
    refetch: refetchFn,
  } = useQuery({
    queryKey: ['zero-fallback', name, args],
    queryFn: async () => {
      const sentAt = Date.now();
      const rows = await executeFallbackQuery!(name, args);
      noteSent(queryKey, sentAt);
      return rows;
    },
    enabled: effectiveEnabled,
    refetchInterval: pollIntervalMs,
    staleTime: pollIntervalMs - 1000,
    retry: 2,
  });

  // Read through dataUpdatedAt, so a refetch that returns the same rows still re-renders.
  const sentAt = dataUpdatedAt > 0 ? (sentAtByQuery.get(queryKey) ?? 0) : 0;
  const isCachedCopy = askKey === null || sentAt < askedAt;
  const details = useMemo((): QueryResultDetails => {
    if (isError && error) {
      return {
        type: 'error',
        retry: () => void refetchFn(),
        refetch: () => void refetchFn(),
        error: {
          type: 'app',
          message: error.message ?? 'Unknown error',
        },
      };
    }
    if (isSuccess) {
      const complete: QueryResultDetails = { type: 'complete' };
      if (isCachedCopy) cachedDetails.add(complete);
      return complete;
    }
    return { type: 'unknown' };
  }, [isSuccess, isError, error, refetchFn, isCachedCopy]);

  const resultData = useMemo(() => {
    if (data === undefined || data === null) {
      return (singular ? undefined : []) as TReturn;
    }
    return data as TReturn;
  }, [data, singular]);

  return useMemo(
    () => [resultData, details] as unknown as QueryResult<TReturn>,
    [resultData, details],
  );
}
