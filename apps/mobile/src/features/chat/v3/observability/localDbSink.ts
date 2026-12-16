import type { Logger } from '@/src/observability/logging/Logger';
import {
  CHAT_LOCAL_DB_FAILED,
  CHAT_LOCAL_DB_RESET,
  type AppLogEventMap,
} from '@/src/observability/logging/events';

type Fields<K extends keyof AppLogEventMap> = AppLogEventMap[K];

// Loaded on first use so the database can be imported by node tests, which have no React Native.
const appLogger = (): Logger<AppLogEventMap> =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (require('@/src/observability/logging/appLogger') as { logger: Logger<AppLogEventMap> }).logger;

// Telemetry must never break the database.
const send = (log: () => void): void => {
  try {
    log();
  } catch {
    // No logger (node tests) or a failing transport.
  }
};

const errorText = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).slice(0, 300);

/** The chat database could not be opened, or a sync could not write into it. */
export const reportDbFailed = (
  fields: Omit<Fields<typeof CHAT_LOCAL_DB_FAILED>, 'error'>,
  error: unknown,
): void =>
  send(() => appLogger().error(CHAT_LOCAL_DB_FAILED, { ...fields, error: errorText(error) }));

/** The stored chats were dropped: the file was rebuilt, or its rows were in an old shape. */
export const reportDbReset = (fields: Fields<typeof CHAT_LOCAL_DB_RESET>): void =>
  send(() => appLogger().warn(CHAT_LOCAL_DB_RESET, fields));
