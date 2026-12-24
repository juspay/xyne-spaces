// What Spaces answers for a public-only read: the token claw-auth asks for, and search, whose index
// can't tell on its own that a hit is public.

const mockMint = jest.fn((_install: unknown, opts: { publicOnly?: boolean }) => ({ token: opts.publicOnly ? 'public' : 'full', expiresAt: 1 }));
const mockSearch = jest.fn();
const mockPostgres: Record<string, jest.Mock> = {};

jest.mock('@/config/env', () => ({ config: { enc: { enableDbEncryption: false } } }));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock('@xyne/shared', () => ({
  ChannelVisibility: { PUBLIC: 'PUBLIC' },
  ChannelScopeType: { DM: 'DM', GROUP_DM: 'GROUP_DM' },
  isCiphertextValue: () => false,
}));
jest.mock('@/framework/api', () => ({
  controller: (_contract: unknown, a: unknown, b?: unknown) => b ?? a,
  ContractError: class extends Error {
    constructor(readonly status: number, readonly body: unknown) {
      super(`${status}`);
    }
  },
}));
jest.mock('@/framework/answerEncryption', () => ({ answerEncryptionOn: () => false }));
jest.mock('@/middleware/decryptionMiddleware', () => ({ hasTransitCaller: () => false }));
jest.mock('@/middleware/validation', () => ({ checkSearchFilters: jest.fn() }));
jest.mock('@/middleware/errorHandler', () => ({ AppError: class extends Error {} }));
jest.mock('@/database/client', () => ({ db: {} }));
jest.mock('@/validators/vespaSearchValidator', () => ({}));
jest.mock('@/api/vespa-search/vespa-search.controller', () => ({ vespaSchemaFor: jest.fn() }));
jest.mock('@/services/cacConfigService', () => ({ cacContextOf: jest.fn() }));
jest.mock('@/services/queryIntent', () => ({ classifyQueryIntent: jest.fn() }));
jest.mock('@/services/vespaSearch', () => ({ searchVespa: jest.fn(), vespaClient: { search: mockSearch } }));
jest.mock('@/bypassAcl/workspace/claw', () => ({
  findAgentBotInstall: async () => ({ appId: 'app-1', installedAppId: 'iid-1', botUserId: 'bot-1', workspaceId: 'ws-1' }),
  agentBotFindUsers: jest.fn(),
}));
jest.mock('@/claw/passkeyVouch', () => ({}));
jest.mock('@/claw/botNote', () => ({ BOT_NOTE_HEADER: 'x-claw-bot-note', readBotNote: () => ({ workspaceId: 'ws-1' }) }));
jest.mock('@/claw/agentApps', () => ({
  mintAgentAppToken: mockMint,
  ClawAgentError: class extends Error {
    constructor(message: string, readonly status: number) {
      super(message);
    }
  },
}));
jest.mock('@/api/clawReader', () => ({
  clawReader: (user: { id: string }) => ({
    db: new Proxy({}, { get: (_t, model: string) => ({ findMany: (mockPostgres[model] ??= jest.fn(async () => [])) }) }),
    scope: async (model: string, where: object) => ({ ...where, readableBy: `${model}:${user.id}` }),
  }),
}));

import { clawAreaSearch } from '@/api/vespa-search/claw/claw.controller';
import { clawAgentAppToken } from '@/api/claw-agents/claw-agents.controller';
import { PUBLIC_READER_ID } from './publicOnly';

type Handler = (ctx: unknown) => Promise<Record<string, unknown>>;

describe('POST /service/app-token', () => {
  const ask = (read?: unknown) =>
    (clawAgentAppToken as unknown as Handler)({ headers: {}, body: { appId: 'app-1', workspaceId: 'ws-1', botUserId: 'bot-1', ...(read === undefined ? {} : { read }) } });

  it('says "public" only with a public-only token', async () => {
    expect(await ask('public')).toMatchObject({ token: 'public', read: 'public' });
    const full = await ask();
    expect(full).toMatchObject({ token: 'full' });
    expect(full).not.toHaveProperty('read');
  });

  it('refuses any other read instead of giving the full token', async () => {
    for (const read of ['Public', '', null, true]) await expect(ask(read)).rejects.toMatchObject({ status: 400 });
    expect(mockMint).not.toHaveBeenCalledWith(expect.anything(), { publicOnly: false });
  });

  beforeEach(() => jest.clearAllMocks());
});

describe('search for a public-only caller', () => {
  const search = (id: string, searchArea: string) =>
    (clawAreaSearch as unknown as Handler)({ body: { searchArea, query: 'x' }, user: { id, workspaceId: 'ws-1' }, transitCaller: {} });
  const found = (sddocname: string, ...ids: string[]) =>
    mockSearch.mockResolvedValue({
      root: { fields: { totalCount: ids.length }, children: ids.map((docId) => ({ relevance: 1, fields: { docId, sddocname, workspaceId: 'ws-1' } })) },
    });
  const idsOf = (answer: Record<string, unknown>) => (answer['hits'] as { fields: { docId: string } }[]).map((h) => h.fields.docId);

  it.each([
    ['message', 'chat_message', 'message', 'messageId'],
    ['channel', 'chat_container', 'channel', 'id'],
    ['ticket', 'ticket', 'ticket', 'id'],
  ])('keeps only the hits Postgres says are public, and no total: %s', async (area, source, model, key) => {
    found(source, 'public-1', 'for-one-person');
    (mockPostgres[model] ??= jest.fn()).mockResolvedValue([{ [key]: 'public-1' }]);
    const answer = await search(PUBLIC_READER_ID, area);
    expect(idsOf(answer)).toEqual(['public-1']);
    expect(answer).not.toHaveProperty('totalCount');
    expect(mockPostgres[model]!.mock.calls[0]![0]).toMatchObject({ where: { [key]: { in: ['public-1', 'for-one-person'] }, readableBy: `${model}:${PUBLIC_READER_ID}` } });
    expect(mockSearch.mock.calls.at(-1)![0].yql).toContain('isPrivate contains "false"');
  });

  it("leaves everyone else's search as it was", async () => {
    found('chat_message', 'm1', 'm2');
    const answer = await search('U1', 'message');
    expect(idsOf(answer)).toEqual(['m1', 'm2']);
    expect(answer).toMatchObject({ totalCount: 2 });
    expect(mockSearch.mock.calls.at(-1)![0].yql).toContain('permissions contains');
  });
});
