// What Spaces answers for a public-only read: the token claw-auth asks for, and search, whose index
// can't tell on its own that a hit is public.

const mockMint = jest.fn((_install: unknown, opts: { publicOnly?: boolean }) => ({ token: opts.publicOnly ? 'public' : 'full', expiresAt: 1 }));
const mockUserToken = jest.fn((claims: object): string | undefined => JSON.stringify(claims));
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
  agentBotUserRole: async (_claim: unknown, id: string) => ({ value: { member: 'MEMBER', guest: 'GUEST' }[id] ?? null }),
}));
jest.mock('@/claw/passkeyVouch', () => ({}));
jest.mock('@/services/clawUserToken', () => ({ mintClawUserToken: (claims: object) => mockUserToken(claims) }));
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
import { clawAgentAppToken, clawAgentPersonUserToken } from '@/api/claw-agents/claw-agents.controller';
import { PUBLIC_READER_ID } from './publicOnly';

type Handler = (ctx: unknown) => Promise<Record<string, unknown>>;

describe('POST /service/app-token', () => {
  const ask = (read?: unknown, forUser: string | undefined = 'member') =>
    (clawAgentAppToken as unknown as Handler)({ headers: {}, body: { appId: 'app-1', workspaceId: 'ws-1', botUserId: 'bot-1', ...(read === undefined ? {} : { read, forUser }) } });

  it('says "public" only with a public-only token', async () => {
    expect(await ask('public')).toMatchObject({ token: 'public', read: 'public' });
    const full = await ask();
    expect(full).toMatchObject({ token: 'full' });
    expect(full).not.toHaveProperty('read');
  });

  it('names the person it is for only when they are a guest, and refuses one who is not in the workspace', async () => {
    await ask('public', 'member');
    await ask('public', 'guest');
    expect(mockMint.mock.calls.map(([, opts]) => opts)).toEqual([{ publicOnly: true, guest: undefined }, { publicOnly: true, guest: 'guest' }]);
    for (const nobody of ['elsewhere', '']) await expect(ask('public', nobody)).rejects.toMatchObject({ status: 400 });
  });

  it('refuses any other read instead of giving the full token', async () => {
    for (const read of ['Public', '', null, true]) await expect(ask(read)).rejects.toMatchObject({ status: 400 });
    expect(mockMint).not.toHaveBeenCalled();
  });

  beforeEach(() => jest.clearAllMocks());
});

describe('POST /user-token', () => {
  const ask = (user: object) => (clawAgentPersonUserToken as unknown as Handler)({ user });

  it('gives the token of the person whose session it is', async () => {
    const { token } = await ask({ id: 'u1', workspaceId: 'ws-1', memberId: 'm1', role: 'ADMIN' });
    expect(JSON.parse(String(token))).toEqual({ sub: 'u1', workspaceId: 'ws-1', memberId: 'm1' });
  });

  it('answers 503 when Claw user access is off', async () => {
    mockUserToken.mockReturnValueOnce(undefined);
    await expect(ask({ id: 'u1', workspaceId: 'ws-1', memberId: 'm1' })).rejects.toMatchObject({ status: 503 });
  });
});

describe('search for a public-only caller', () => {
  const search = (id: string, searchArea: string) =>
    (clawAreaSearch as unknown as Handler)({ body: { searchArea, query: 'x' }, user: { id, workspaceId: 'ws-1', ...(id === PUBLIC_READER_ID ? { publicOnly: true } : {}) }, transitCaller: {} });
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
