const TICKET_COLUMNS = new Set(['id', 'title', 'status', 'createdAt']);

jest.mock('@xyne/shared', () => ({
  FormEntityType: { TICKET: 'TICKET', SUB_TICKET: 'SUB_TICKET', RELEASE_ENV_FORM: 'RELEASE_ENV_FORM', RELEASE_MIGRATION_FORM: 'RELEASE_MIGRATION_FORM' },
  FormFieldType: {},
  toTypedFormEntityValue: jest.fn(),
}));
jest.mock('@/utils/fieldDefinition', () => ({ resolveFieldDefinitionsByIds: jest.fn() }));
jest.mock('@/database/repositories/formEntityValueRepository', () => ({ findFormEntityValueKeys: jest.fn(), findFormEntityValues: jest.fn() }));
jest.mock('@/utils/formEntityValueHash', () => ({ formEntityValueTextHash: jest.fn() }));
jest.mock('./genericFieldRegistry', () => {
  const field = (name: string) => ({ name, type: 'string', sortable: true, filterable: true, aggregatable: true });
  return {
    hasField: (model: string, name: string) => model === 'Ticket' && TICKET_COLUMNS.has(name),
    getModelFields: () => new Map(),
    getFieldMetadata: () => undefined,
    GenericFieldRegistry: {
      getInstance: () => ({
        getAvailableFields: async () => ({ system: [...TICKET_COLUMNS].map(field), custom: [] }),
      }),
    },
  };
});

import type { PrismaClient } from '@prisma/client';
import { GenericQueryBuilder } from './genericQueryBuilder';
import { createQueryService } from './queryService';
import type { GenericQuery } from './types';

const prismaError = 'Invalid `prisma.ticket.findMany()` invocation in /srv/app/genericQueryBuilder.ts: Unknown field `secret`';
const findMany = jest.fn();
const prisma = { ticket: { findMany } } as unknown as PrismaClient;

const query = (overrides: Partial<GenericQuery>): GenericQuery => ({ entityType: 'TICKET', ...overrides }) as GenericQuery;

beforeEach(() => findMany.mockReset());

describe('analytics query field allow-list', () => {
  it('validateQuery rejects a relation or unknown name in select', async () => {
    const service = createQueryService(prisma);
    const result = await service.validateQuery(query({ select: ['title', 'createdByUser', 'metadata'] }));
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual(["Unknown field in select: 'createdByUser'", "Unknown field in select: 'metadata'"]);
  });

  it('validateQuery accepts listed select fields', async () => {
    const service = createQueryService(prisma);
    await expect(service.validateQuery(query({ select: ['id', 'title'] }))).resolves.toEqual({ valid: true, errors: [] });
  });

  it.each([
    ['select', { select: ['conversation'] }],
    ['orderBy', { orderBy: [{ field: 'channel', direction: 'ASC' }] }],
    ['groupBy', { groupBy: ['activities'] }],
  ])('the builder refuses an unlisted field in %s without calling Prisma', async (_clause, overrides) => {
    const result = await new GenericQueryBuilder(prisma).execute(query(overrides as Partial<GenericQuery>));
    expect(result).toMatchObject({ success: false, error: { code: 'INVALID_FIELD' } });
    expect(findMany).not.toHaveBeenCalled();
  });

  it('answers a Prisma failure with a generic message, not the Prisma error', async () => {
    findMany.mockRejectedValue(new Error(prismaError));
    const result = await new GenericQueryBuilder(prisma).execute(query({ select: ['title'] }));
    expect(result).toMatchObject({ success: false, error: { code: 'EXECUTION_ERROR', message: 'Query execution failed' } });
    expect(JSON.stringify(result)).not.toContain('prisma');
  });
});
