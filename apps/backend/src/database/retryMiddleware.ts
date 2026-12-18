import { withRetry } from '@/utils/retry';

interface ExtendableClient {
  $extends(extension: unknown): unknown;
}

/**
 * Retries a query that failed on a transient connection error (withRetry). A query extension over
 * every operation, raw SQL included, so it covers what the `$use` middleware it replaces covered.
 *
 * Add it after the other hook extensions and before the unreadable/encryption/audit/ACL layers
 * (client.ts): extensions run in the order they are added, so a retry re-runs the layers after it,
 * as the middleware did.
 */
export function withPrismaRetry<T extends ExtendableClient>(client: T, prefix = 'prisma'): T {
  return client.$extends({
    name: 'prisma-retry',
    query: {
      async $allOperations({ model, operation, args, query }: {
        model?: string;
        operation: string;
        args: unknown;
        query: (args: unknown) => Promise<unknown>;
      }) {
        return withRetry(() => query(args), `${prefix}.${model ?? 'raw'}.${operation}`);
      },
    },
  }) as T;
}
