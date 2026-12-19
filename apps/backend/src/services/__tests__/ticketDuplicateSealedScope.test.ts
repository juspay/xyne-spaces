const stored = [
  { entityId: 'same', fieldId: 'merchant', textHash: 'hash-swiggy' },
  { entityId: 'other', fieldId: 'merchant', textHash: 'hash-zomato' },
  { entityId: 'late', fieldId: 'merchant', textHash: 'hash-swiggy' },
];
const searches: Array<{ limit: number; ticket: { dynamicFieldValues?: string[] } }> = [];
const hits = ['other', 'same', 'late'];

const client = {
  user: { findUnique: async () => ({ workspaceId: 'w1', role: 'USER' }) },
  ticket: { findMany: async ({ where }: { where: { AND: [unknown, { id: { in: string[] } }] } }) => where.AND[1].id.in.map(id => ({ id })) },
};

jest.mock('@/database/client', () => ({ DatabaseClient: { getInstance: () => client } }));
jest.mock('@/config/env', () => ({ config: { isTestEnv: false, formFieldTextHashKey: 'ab'.repeat(32) } }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('@/database/readFacts', () => ({}));
jest.mock('@/database/tenant/workspace-utils', () => ({}));
jest.mock('@/database/acl/tables/tickets-acl', () => ({
  TicketsACL: class {
    getWhereClause = async () => ({});
  },
}));
jest.mock('@/database/repositories/emailChannelPreferenceRepository', () => ({ EmailChannelPreferenceRepository: class {} }));
jest.mock('@/services/redisService', () => ({ redisService: {} }));
jest.mock('@/vespa/src/types', () => ({ RankProfile: {} }));
jest.mock('@/utils/contentUtils', () => ({ extractPlainTextFromHtml: (text: string) => text }));
jest.mock('@/utils/fieldDefinition', () => ({
  resolveBoardTicketFormId: async () => 'form',
  resolveFormFieldDefinitionsForForm: async () => [
    { id: 'merchant', fieldType: 'STRING' },
    { id: 'amount', fieldType: 'NUMBER' },
  ],
}));
jest.mock('@/agents/ticket-duplicate', () => ({
  isJevScoringEnabled: async () => false,
  analyzeTicketDuplicates: async () => ({ isDuplicate: false, confidence: 0, reason: '', matches: [] }),
}));
jest.mock('@/services/vespaSearch', () => ({
  vespaService: {
    searchService: {
      searchVespa: async (_query: string, _userId: string, _types: string[], options: (typeof searches)[number]) => {
        searches.push(options);
        return { root: { children: hits } };
      },
    },
  },
}));
jest.mock('@/services/vespaSearch/resultTransform', () => ({
  transformVespaResults: async (ids: string[]) => ids.map(id => ({ type: 'ticket', id, title: id, metadata: {} })),
}));
jest.mock('@/database/repositories/formEntityValueRepository', () => ({
  findFormEntityValueKeys: async (_client: unknown, { where }: { where: { entityId: { in: string[] }; OR: Array<{ fieldId: string; textHash: string }> } }) =>
    stored.filter(row => where.entityId.in.includes(row.entityId) && where.OR.some(w => w.fieldId === row.fieldId && w.textHash === row.textHash)),
}));

import { UnreadableString } from '@xyne/spec';
import { ticketDuplicateService, type DuplicateScopeFieldValue } from '@/services/ticketDuplicateService';

const check = async (fields: string[], scopeFieldValues: DuplicateScopeFieldValue[], limit = 5) => {
  const { candidates } = await ticketDuplicateService.checkDuplicates({
    title: 'Payment failed', description: '', projectId: 'p1', userId: 'u1', limit, channelId: 'c1', scopeFieldValues,
    preference: { boardId: 'b1', duplicateScopeConfig: JSON.stringify({ enabled: true, scopeFieldGlobalIds: fields }) } as never,
  });
  return candidates.map(candidate => candidate.id);
};
const sealedMerchant = { fieldId: 'merchant', value: UnreadableString.make('ENC:v1|dek|x'), textHash: 'hash-swiggy' };

beforeEach(() => void (searches.length = 0));

it('searches by plain text as before, hash or no hash', async () => {
  const ids = await check(['merchant'], [{ fieldId: 'merchant', value: 'Swiggy', textHash: 'hash-swiggy' }]);
  expect(searches[0].ticket.dynamicFieldValues).toEqual(['merchant::Swiggy']);
  expect(searches[0].limit).toBe(15);
  expect(ids).toEqual(hits);
});

it('picks the tickets with the same sealed text by its hash', async () => {
  const ids = await check(['merchant', 'amount'], [sealedMerchant, { fieldId: 'amount', value: 500 }]);
  expect(searches[0].ticket.dynamicFieldValues).toEqual(['amount::500']);
  expect(searches[0].limit).toBeGreaterThan(15);
  expect(ids).toEqual(['same', 'late']);
});

it('matches before it cuts the list to the limit', async () => {
  expect(await check(['merchant'], [sealedMerchant], 1)).toEqual(['same']);
});

it('skips the check when the sealed text is blank', async () => {
  expect(await check(['merchant'], [{ ...sealedMerchant, textHash: null }])).toEqual([]);
  expect(searches).toHaveLength(0);
});
