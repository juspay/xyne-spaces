import { Prisma } from '@prisma/client';

/** The only operations a read-only client runs: model reads. Anything else, including any operation Prisma adds later, is refused. */
const READ_OPERATIONS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
]);

/**
 * Refuses every write (create, update, upsert, delete and their many/andReturn forms) and every
 * raw query. Raw reads are refused too: the ACL extension does not scope them, so they could read any workspace's rows.
 */
export const readOnlyExtension = Prisma.defineExtension({
  name: 'read-only',
  query: {
    $allOperations({ model, operation, args, query }) {
      if (!model || !READ_OPERATIONS.has(operation)) {
        throw new Error(`[read-only client] ${model ?? 'raw'}.${operation} refused: this client only reads`);
      }
      return query(args);
    },
  },
});
