import { generateKeyPairSync } from 'crypto';

// A person's run without their access reads only what is public: the token Spaces signs for it, the
// routes that token is good for, who it reads as, and the rows it gets.

const spaces = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const mockConfig = {
  xyneClaw: { delegationPrivateKey: spaces.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), delegationKeyId: 'spaces-1', delegationPublicKeys: '' },
  enc: { enableDbEncryption: true },
};
const install = { appId: 'app-1', installedAppId: 'iid-1', botUserId: 'bot-1', workspaceId: 'ws-1' };
const mockFindMany = jest.fn(async (_args: unknown): Promise<unknown[]> => []);
const mockRepliedWith = { message: mockFindMany };

jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock('@xyne/shared', () => ({
  UserType: { AGENT: 'AGENT' },
  UserStatus: { ACTIVE: 'ACTIVE' },
  ChannelVisibility: { PUBLIC: 'PUBLIC', PRIVATE: 'PRIVATE' },
  ChannelScopeType: { DM: 'DM', GROUP_DM: 'GROUP_DM' },
}));
jest.mock('@/database/client', () => ({ db: {}, readReplicaDb: mockRepliedWith }));
jest.mock('@/services/encryptionService', () => ({ decrypt: (v: string) => v }));
jest.mock('@/bypassAcl/workspace/claw', () => ({ findAgentBotInstall: jest.fn(async () => install) }));
jest.mock('@/bypassAcl/tenantUtils', () => ({ resolveWorkspaceIdFromModel: jest.fn(async () => 'ws-1') }));
jest.mock('@/bypassAcl/requestAuthServices', () => ({
  findInstalledAppForAppTokenData: jest.fn(async () => null),
  findAppForAppTokenData: jest.fn(async () => null),
  getGrantedPermissionsForAppTokenData: jest.fn(async () => ({ effectiveNames: [], hasPendingChanges: false })),
  findUserForAppTokenData: jest.fn(async () => ({ id: 'bot-1', providerUserId: '', email: 'bot@x', name: 'Bot', workspaceId: 'ws-1', orgMemberId: 'member-1', role: 'ADMIN', userType: 'AGENT' })),
  findOrgMemberForAppTokenData: jest.fn(async () => ({ role: 'OWNER' })),
}));
jest.mock('@/database/tenant/acl-extension', () => ({ isWorkspaceScopedModel: () => false }));
// Each table's own rule, as "what `userId` may read".
jest.mock('@/database/acl', () => ({
  ACLFactory: { getACL: (model: string, ctx: { userId: string }) => ({ applyToWhere: async () => ({ ownRule: `${model}:${ctx.userId}` }) }) },
}));
jest.mock('@/framework/api', () => ({
  ContractError: class extends Error {
    constructor(readonly status: number, readonly body: unknown) {
      super(`${status}`);
    }
  },
}));

import type { NextFunction, Request, Response } from 'express';
import { api } from '@xyne/spec';
import { clawReader } from '@/api/clawReader';
import { authenticateApp } from '@/apps/middelware/authenticator';
import type { AuthenticatedUser } from '@/types/express';
import { isAgentAppToken, mintAgentAppToken, verifyAgentAppToken } from './agentApps';
import { PUBLIC_READER_ID, publicRows } from './publicOnly';

const full = mintAgentAppToken(install)!.token;
const publicOnly = mintAgentAppToken(install, { publicOnly: true })!.token;
const forGuest = mintAgentAppToken(install, { publicOnly: true, guest: 'guest-1' })!.token;

/** A call to `contract` with `token`: who it is served as, or what it was refused with. */
async function call(token: string, contract: unknown): Promise<{ user?: AuthenticatedUser; status?: number; body?: { code?: string } }> {
  const out: { status?: number; body?: { code?: string } } = {};
  const res = { status: (s: number) => ((out.status = s), res), json: (b: never) => ((out.body = b), res) };
  const req = { headers: { authorization: `Bearer ${token}` }, method: 'GET', apiContract: contract } as unknown as Request;
  let served = false;
  await authenticateApp(req, res as unknown as Response, (() => (served = true)) as unknown as NextFunction);
  return served ? { user: req.user } : out;
}

beforeEach(() => jest.clearAllMocks());

describe('a public-only agent token', () => {
  it('says what it is by its own type, which the full token never has', async () => {
    const typ = (token: string) => (JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString()) as { typ: string }).typ;
    expect([typ(full), typ(publicOnly)]).toEqual(['claw-app+jwt', 'claw-app-public+jwt']);
    expect([isAgentAppToken(full), isAgentAppToken(publicOnly)]).toEqual([true, true]);
    expect(await verifyAgentAppToken(full)).toEqual({ ...install, publicOnly: false });
    expect(await verifyAgentAppToken(publicOnly)).toEqual({ ...install, publicOnly: true });
  });

  it("can't be turned into the full one by changing its type", async () => {
    const [header, ...rest] = publicOnly.split('.');
    const changed = { ...(JSON.parse(Buffer.from(header!, 'base64url').toString()) as object), typ: 'claw-app+jwt' };
    expect(await verifyAgentAppToken([Buffer.from(JSON.stringify(changed)).toString('base64url'), ...rest].join('.'))).toBeNull();
  });

  it("reads as someone in no channel with no role, where the full token reads as the agent's bot", async () => {
    expect((await call(full, api.messages.claw.list)).user).toMatchObject({ id: 'bot-1', role: 'ADMIN', orgRole: 'OWNER', memberId: 'member-1' });
    expect((await call(publicOnly, api.messages.claw.list)).user).toMatchObject({
      id: PUBLIC_READER_ID, workspaceId: 'ws-1', role: 'MEMBER', orgRole: 'MEMBER', memberId: '', publicOnly: true,
    });
  });

  it('reads as the guest it is for, who sees less than the rest of the workspace', async () => {
    const { user } = await call(forGuest, api.messages.claw.list);
    expect(user).toMatchObject({ id: 'guest-1', workspaceId: 'ws-1', role: 'GUEST', orgRole: 'MEMBER', memberId: '', publicOnly: true });
    const { AND } = (await clawReader(user).scope('channel', {})) as unknown as { AND: object[] };
    expect(AND).toEqual([publicRows('channel'), { ownRule: 'channel:guest-1' }]);
  });

  it.each([
    ['a write', api.tickets.claw.create],
    ['attachments', api.attachments.claw.list],
    ['canvases', api.canvas.claw.list],
    ['calls', api.calls.claw.list],
    ['emails', api.email.claw.byConversation],
    ['the knowledge base', api.vespaSearch.claw.kbSearch],
    ['memory', api.memory.claw.search],
    ['the bulk searches', api.vespaSearch.claw.evidencePack],
    ['a request no contract matches', undefined],
  ])('is refused for %s', async (_what, contract) => {
    expect(await call(publicOnly, contract)).toMatchObject({ status: 403, body: { code: 'PERSON_ACCESS_REQUIRED' } });
    expect((await call(full, contract)).user?.id).toBe('bot-1');
  });

  it("passes the transit proxy's token check, which runs before every call", async () => {
    expect((await call(publicOnly, api.internal.transitProxy.verifyToken)).user?.id).toBe(PUBLIC_READER_ID);
  });
});

describe('what a public-only caller reads', () => {
  const user = { id: PUBLIC_READER_ID, workspaceId: 'ws-1', publicOnly: true } as AuthenticatedUser;
  const bot = { id: 'bot-1', workspaceId: 'ws-1' } as AuthenticatedUser;
  const channel = { visibility: 'PUBLIC', scopeType: { notIn: ['DM', 'GROUP_DM'] } };

  it("is the public rows, on top of the table's own rule; nobody else's reads change", async () => {
    expect(await clawReader(user).scope('message', { messageId: 'm1' })).toEqual({
      AND: [{ messageId: 'm1' }, { visibleTo: null, conversation: { channel } }, { ownRule: `message:${PUBLIC_READER_ID}` }],
    });
    expect(await clawReader(bot).scope('message', { messageId: 'm1' })).toEqual({ AND: [{ messageId: 'm1' }, { ownRule: 'message:bot-1' }] });
  });

  it.each([
    ['channel', channel],
    ['channelParticipant', { channel }],
    ['conversation', { channel }],
    ['ticket', { channel }],
    ['ticketTag', { ticket: { channel } }],
  ] as const)('never counts a DM as public: %s', (model, rows) => {
    expect(publicRows(model)).toEqual(rows);
  });

  it('refuses a table that is not listed', async () => {
    await expect(clawReader(user).scope('messageAttachment', {})).rejects.toMatchObject({ status: 403 });
    await expect(clawReader(user).scope('userGroupMapping', {})).rejects.toMatchObject({ status: 403 });
    await expect(clawReader(bot).scope('messageAttachment', {})).resolves.toEqual({ ownRule: 'messageAttachment:bot-1' });
  });
});
