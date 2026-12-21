import { Prisma } from '@prisma/client';
import { assertEnumTextForModel } from '@/validation/enumTextFields';
import { logger } from '@/utils/logger';

const WRITE_ACTIONS = new Set(['create', 'createMany', 'update', 'updateMany', 'upsert']);

/** Rejects a Prisma write whose enum-like text columns hold a value outside their enum. */
export const enumTextValidationExtension = Prisma.defineExtension({
  name: 'enum-text-validation',
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        if (WRITE_ACTIONS.has(operation)) {
          const writeArgs = (args ?? {}) as Record<string, unknown>;

          try {
            switch (operation) {
              case 'upsert':
                assertEnumTextForModel(model, writeArgs.create as Record<string, unknown>);
                assertEnumTextForModel(model, writeArgs.update as Record<string, unknown>);
                break;
              case 'createMany': {
                const data = writeArgs.data;
                const rows = Array.isArray(data) ? data : [data];
                for (const row of rows) {
                  assertEnumTextForModel(model, row as Record<string, unknown>);
                }
                break;
              }
              default:
                assertEnumTextForModel(model, writeArgs.data as Record<string, unknown>);
            }
          } catch (error) {
            logger.error('[EnumTextValidation] Rejected Prisma write', {
              model,
              action: operation,
              reason: error instanceof Error ? error.message : String(error),
            });
            throw error;
          }
        }

        return query(args);
      },
    },
  },
});
