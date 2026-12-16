import type { Logger } from '@/src/observability/logging/Logger';
import {
  CHAT_PENDING_RETRY_MUTATION_RESULT,
  CHAT_PENDING_RETRY_TAPPED,
  type AppLogEventMap,
} from '@/src/observability/logging/events';

import { createPendingRetryReporter } from './pendingRetry';

// Loaded on first use so the outbox can be imported by node tests, which have no React Native.
const appLogger = (): Logger<AppLogEventMap> =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (require('@/src/observability/logging/appLogger') as { logger: Logger<AppLogEventMap> }).logger;

/** V3's retry telemetry through the logger V2's retry telemetry uses. */
export const pendingRetryReporter = createPendingRetryReporter({
  tapped: fields => appLogger().info(CHAT_PENDING_RETRY_TAPPED, fields),
  result: fields =>
    fields.outcome === 'error'
      ? appLogger().error(CHAT_PENDING_RETRY_MUTATION_RESULT, fields)
      : appLogger().info(CHAT_PENDING_RETRY_MUTATION_RESULT, fields),
});
