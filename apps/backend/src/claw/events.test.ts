import { createHash, generateKeyPairSync } from 'crypto';

const spaces = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const dataPlane = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const mockConfig = {
  xyneClaw: {
    delegationPrivateKey: spaces.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    delegationKeyId: 'spaces-1',
    delegationPublicKeys: '',
    servicePublicKeys: '',
    dataPlanePublicKeys: JSON.stringify({ 'data-plane-1': dataPlane.publicKey.export({ type: 'spki', format: 'pem' }).toString() }),
    authUrl: 'http://claw-auth.internal:3003/',
    callbackUrl: 'http://spaces/',
    clawAuthCallbackUrlAutomation: 'http://claw-auth.internal:3003/claw/api/v1/webhook/result',
    transitKeyVersion: 2 as number | undefined,
  },
};
const mockTwin = jest.fn(async (_args: unknown): Promise<{ id: string } | null> => null);
jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@xyne/shared', () => ({ UserType: { AGENT: 'AGENT' }, UserStatus: { ACTIVE: 'ACTIVE', INACTIVE: 'INACTIVE' } }));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock('@/database/client', () => ({ db: { user: { findFirst: (args: unknown) => mockTwin(args) } } }));
jest.mock('@/database/tenant/context', () => ({ runAsSystem: (fn: () => unknown) => fn() }));
jest.mock('./agentApps', () => ({ findAgentInstall: async (appId: string, workspaceId: string) => ({ appId, installedAppId: 'iid1', botUserId: 'bot1', workspaceId }) }));
jest.mock('./workspaceFacts', () => ({ workspaceQuery: async (workspaceId: string) => `workspaceId=${workspaceId}`, isWorkspaceUnmapped: async () => false }));
jest.mock('@/apps/core/eventSubscriptionUtils', () => ({}));
jest.mock('@/apps/core/flowToken', () => ({}));
jest.mock('@/services/accessTokenService', () => ({}));
jest.mock('@/services/clawUserToken', () => ({}));
jest.mock('@/services/encryptionService', () => ({}));
jest.mock('@/services/redisService', () => ({}));
jest.mock('@/services/llm/unreadablePrompt', () => ({ holdsUnreadable: () => false, unreadableTextValue: async (parts: string[]) => parts.join('') }));
jest.mock('@/services/encryption/unreadableBuilder', () => ({}));
jest.mock('@/services/encryption/egress', () => ({
  ...jest.requireActual<object>('@/services/encryption/egress'),
  isEgressGatewayOn: () => false,
  sendExternal: async ({ direct, body }: { direct: { url: string }; body: unknown }) => {
    const res = await fetch(direct.url, { method: 'POST', body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  },
}));
const mockSeal = jest.fn(async (body: { content: string }, _caller: unknown, _workspaceId: unknown) => ({ body: { content: `ENC:v1|tk-2|${body.content.length}` } }));
jest.mock('@/services/encryption/transformForRecipient', () => ({ transformPayloadForClient: mockSeal }));
const mockInstallRows = jest.fn();
jest.mock('@/bypassAcl/workspace/claw', () => ({ findAgentBotInstall: async (install: object) => install, findActiveAgentInstallRows: mockInstallRows }));
jest.mock('./runApproval', () => ({ runApprovalFor: jest.fn(async () => undefined) }));

import { UnreadableString } from '@xyne/spec';
import { clawClient } from '@/automations/services/claw-client';
import { runS2SClawAgent } from '@/services/clawAgentService';
import { requestDraft } from '@/services/proactivity/dispatch';
import { signEs256, signSpacesJwt, spacesPublicKey, verifyEs256 } from './jwt';
import { personBotNote, readBotNote } from './botNote';
import { agentEventUrl, agentFlowActionUrl, agentInstallsForUsers, bodyHash, dispatchAgentEvent, mintEventToken, mintOwnRunToken, postAgentFlowAction } from './events';

const agent = { appId: 'app1', installedAppId: 'iid1', botUserId: 'bot1', workspaceId: 'ws1' };

function decode(token: string) {
  const v = verifyEs256(token, spacesPublicKey, { issuer: 'xyne-spaces', audience: 'xyne-claw-auth', typ: 'claw-event+jwt', maxLifetimeSeconds: 600 });
  if (typeof v === 'string') throw new Error(v);
  return v.payload;
}

describe('claw events', () => {
  it('event token names the sender and binds the exact body', () => {
    const body = JSON.stringify({ eventType: 'APP_MENTION', payload: { userId: 'alice', workspaceId: 'ws1' } });
    const p = decode(mintEventToken({ agent, senderUserId: 'alice', eventType: 'APP_MENTION', body })!);
    expect(p).toMatchObject({ sub: 'alice', ws: 'ws1', app: 'app1', prp: 'event:APP_MENTION', bh: bodyHash(body) });
    expect(p.bh).not.toBe(bodyHash(body + ' '));
  });

  it('a system event with no sender is attributed to the agent bot', () => {
    const p = decode(mintEventToken({ agent, eventType: 'X', body: '{}' })!);
    expect(p.sub).toBe('bot1');
  });

  it("the note for an agent's own run names its app and workspace, for a day, and is new each time", () => {
    const read = (token: string) => {
      const v = verifyEs256(token, spacesPublicKey, { issuer: 'xyne-spaces', audience: 'xyne-claw-data-plane', typ: 'claw-own-run+jwt', maxLifetimeSeconds: 86_400 });
      if (typeof v === 'string') throw new Error(v);
      return v.payload;
    };
    const [a, b] = [read(mintOwnRunToken(agent)!), read(mintOwnRunToken(agent)!)];
    expect(a).toMatchObject({ app: 'app1', ws: 'ws1' });
    expect(Number(a.exp) - Number(a.iat)).toBe(86_400);
    expect(a.jti).not.toBe(b.jti);
  });

  it("the note for an agent's own run names the conversation claw-auth starts it in", async () => {
    const posted: Array<Record<string, unknown>> = [];
    const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
      if (init?.method === 'POST') posted.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      const agents = [{ slug: 'helper', enabled: true, spacesAppId: 'app1', spacesAppUserId: 'bot1' }];
      return Response.json(String(url).includes('/agents/installed') ? { success: true, data: agents } : { success: true, sessionId: 's' });
    });
    const run = { sessionId: 'exec-1:step_0', agentSlug: 'helper', workspaceId: 'ws1', task: 't', callbackUrl: 'http://spaces/cb' };
    await clawClient.runAgentForAutomation(run);
    await runS2SClawAgent({ ...run, userId: 'u1' } as never);
    await runS2SClawAgent({ ...run, sessionId: undefined, userId: 'u1' } as never);
    await requestDraft({
      episodeId: 'ep-1', workspaceId: 'ws1', channelId: 'c1', conversationId: 'thread-1', agent: { slug: 'helper', userId: 'bot1', name: 'Helper', description: '' },
      snapshot: { asked: [{ label: 'a', text: 'why?' }] }, answer: ['a'], why: '', context: {},
    } as never);
    fetchMock.mockRestore();

    const conv = (body: Record<string, unknown>) => {
      const v = verifyEs256(String(body.clawRunAgent), spacesPublicKey, { issuer: 'xyne-spaces', audience: 'xyne-claw-data-plane', typ: 'claw-own-run+jwt', maxLifetimeSeconds: 86_400 });
      return typeof v === 'string' ? v : v.payload.conv;
    };
    // claw-auth's lib/conversation-kind.test.ts pins the same two ids.
    const automation = 'automation-ae936d429a82f2ba2d254f504e0f7d24';
    const generated = `automation-${createHash('sha256').update(String(posted[2]!.sessionId)).digest('hex').slice(0, 32)}`;
    expect(posted.map(conv)).toEqual([automation, automation, generated, 'proactivity_ep-1_helper']);
    expect(conv({ clawRunAgent: mintOwnRunToken(agent) })).toBeUndefined();
  });

  it('targets the fixed claw-auth agent endpoint', () => {
    expect(agentEventUrl('app 1')).toBe('http://claw-auth.internal:3003/claw/api/v1/webhook/app/app%201');
  });

  it('refuses to deliver an event from another workspace', async () => {
    await expect(
      dispatchAgentEvent(agent, { eventType: 'APP_MENTION', payload: { userId: 'mallory', workspaceId: 'ws2' }, timestamp: '' } as never)
    ).rejects.toThrow('event workspace does not match');
  });

  it('sends the body unchanged with the token header', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
    const event = { eventType: 'DM', payload: { userId: 'alice', workspaceId: 'ws1', content: 'hi' }, timestamp: 't' } as never;
    const r = await dispatchAgentEvent(agent, event);
    expect(r.status).toBe(200);
    const [, init] = fetchMock.mock.calls[0]!;
    const headers = init!.headers as Record<string, string>;
    expect(decode(headers['x-spaces-event']!).bh).toBe(bodyHash(String(init!.body)));
    fetchMock.mockRestore();
  });

  it('sends a sealed message body (Message.content) as the value it holds', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
    const content = UnreadableString.make('<p>@prad hi</p>');
    await dispatchAgentEvent(agent, { eventType: 'APP_MENTION', payload: { userId: 'alice', content }, timestamp: 't' } as never);
    const [, init] = fetchMock.mock.calls[0]!;
    expect(JSON.parse(String(init!.body)).payload.content).toBe('<p>@prad hi</p>');
    expect(decode((init!.headers as Record<string, string>)['x-spaces-event']!).bh).toBe(bodyHash(String(init!.body)));
    fetchMock.mockRestore();
  });

  describe('a mention of a person', () => {
    const payload = { userId: 'alice', workspaceId: 'ws1', messageId: 'm1', conversationId: 't1', senderName: 'Alice', mentionedUserIds: ['ana'], content: UnreadableString.make('ENC:v1|dek|lunch'), cleanContent: 'lunch' };
    const sent = async (eventType = 'USER_MENTIONED') => {
      const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
      await dispatchAgentEvent(agent, { eventType, payload, timestamp: 't' } as never);
      const body = String(fetchMock.mock.calls[0]![1]!.body);
      fetchMock.mockRestore();
      return { body, payload: JSON.parse(body).payload };
    };

    it('goes to an agent with its text sealed, and a signed note of its message and people', async () => {
      const got = await sent();
      const { clawTwinMention, ...rest } = got.payload;
      expect(rest).toEqual({ userId: 'alice', workspaceId: 'ws1', messageId: 'm1', conversationId: 't1', senderName: 'Alice', mentionedUserIds: ['ana'] });
      expect(got.body).not.toContain('lunch');
      expect(mockSeal).toHaveBeenLastCalledWith({ content: 'ENC:v1|dek|lunch' }, { proxyClient: { role: 'claw', version: 2 } }, 'ws1');
      expect(clawTwinMention.content).toBe('ENC:v1|tk-2|16');
      const note = verifyEs256(clawTwinMention.note, spacesPublicKey, { issuer: 'xyne-spaces', audience: 'xyne-claw-data-plane', typ: 'claw-twin-mention+jwt', maxLifetimeSeconds: 3600 });
      expect(note).toMatchObject({ payload: { msg: 'm1', to: ['ana'], text: bodyHash('ENC:v1|tk-2|16') } });
    });

    it('goes to an agent without a text when that is not sealed', async () => {
      const without = async () => {
        const got = await sent();
        expect(got.payload).toMatchObject({ messageId: 'm1' });
        expect(got.payload.clawTwinMention).toBeUndefined();
        expect(got.body).not.toContain('lunch');
      };
      mockSeal.mockImplementationOnce(async (body) => ({ body }));
      await without();
      mockSeal.mockRejectedValueOnce(new Error('down'));
      await without();
      mockConfig.xyneClaw.transitKeyVersion = undefined;
      await without();
      mockConfig.xyneClaw.transitKeyVersion = 2;
    });

    it('is sealed once for all the agents it goes to, found by their bots alone', async () => {
      const row = (n: number) => ({ id: `i${n}`, appId: `a${n}`, userId: `b${n}`, user: { workspaceId: 'ws1' } });
      mockInstallRows.mockResolvedValue([row(1), row(2)]);
      const agents = await agentInstallsForUsers(['b1', 'b2']);
      const posted: Array<{ payload: { content?: string; clawTwinMention?: { content: string } } }> = [];
      const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async (_url, init) => {
        posted.push(JSON.parse(String(init!.body)));
        return new Response('{}', { status: 200 });
      });
      mockSeal.mockClear();
      const event = { eventType: 'USER_MENTIONED', payload, timestamp: 't' } as never;
      await Promise.all(agents.map((to) => dispatchAgentEvent(to, event)));
      fetchMock.mockRestore();
      expect(posted.map((e) => [e.payload.content, e.payload.clawTwinMention?.content])).toEqual([[undefined, 'ENC:v1|tk-2|16'], [undefined, 'ENC:v1|tk-2|16']]);
      expect(mockSeal).toHaveBeenCalledTimes(1);
    });

    it('is the only event whose text is sealed', async () => {
      expect((await sent('APP_MENTIONED')).payload).toEqual({ ...payload, content: 'ENC:v1|dek|lunch' });
    });
  });

  it('a flow-card click goes to the agent route, signed as the clicking user', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{"type":"ok"}', { status: 200 }));
    const body = JSON.stringify({ actionId: 'approve', context: { messageId: 'm1', userId: 'alice' } });
    await postAgentFlowAction(agent, 'alice', body);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(agentFlowActionUrl('app1'));
    expect(url).toBe('http://claw-auth.internal:3003/claw/api/v1/flow/app/app1/action');
    expect(init!.body).toBe(body);
    const p = decode((init!.headers as Record<string, string>)['x-spaces-event']!);
    expect(p).toMatchObject({ sub: 'alice', app: 'app1', ws: 'ws1', prp: 'event:flow_action', bh: bodyHash(body) });
    fetchMock.mockRestore();
  });

  const noteOf = async (payload: Record<string, unknown>, eventType = 'APP_MENTIONED') => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    await dispatchAgentEvent(agent, { eventType, payload, timestamp: 't' } as never);
    const note = (fetchMock.mock.calls[0]![1]!.headers as Record<string, string>)['x-claw-bot-note']!;
    fetchMock.mockRestore();
    return { note, claims: note ? (JSON.parse(Buffer.from(note.split('.')[1]!, 'base64url').toString()) as Record<string, number | string>) : {} };
  };
  const mention = { userId: 'alice', workspaceId: 'ws1', channelId: 'c1', conversationId: 't1', messageId: 'm1' };

  it('an event carries a bot note for its install, sender and thread, for a day', async () => {
    const { note, claims } = await noteOf(mention);
    expect(claims).toMatchObject({ app: 'app1', bot: 'bot1', ws: 'ws1', kind: 'event', person: 'alice', channel: 'c1', thread: 't1', msg: 'm1' });
    expect(Number(claims.exp) - Number(claims.iat)).toBe(86_400);
    expect(readBotNote(note)).toEqual({ workspaceId: 'ws1' });
  });

  it('a message an agent sent carries no note', async () => {
    mockTwin.mockReset().mockResolvedValue({ id: 'bot2' });
    for (const type of ['APP_MENTIONED', 'DIRECT_MESSAGE', 'USER_MENTIONED']) expect((await noteOf({ ...mention, userId: 'bot2' }, type)).note).toBeUndefined();
    expect(mockTwin.mock.calls[0]![0]).toMatchObject({ where: { id: 'bot2', userType: 'AGENT' } });
    mockTwin.mockReset().mockResolvedValue(null);
  });

  it('only an event that starts a run carries a note; a mention of a person names no one', async () => {
    for (const type of ['EMAIL', 'ADDITIONAL_FORM_FIELD_UPDATED']) expect((await noteOf(mention, type)).note).toBeUndefined();
    expect((await noteOf(mention, 'DIRECT_MESSAGE')).note).toBeDefined();
    const { claims } = await noteOf(mention, 'USER_MENTIONED');
    expect(claims).toMatchObject({ bot: 'bot1', thread: 't1' });
    expect(claims.person).toBeUndefined();
  });

  it('an event is delivered without a note when the sender can not be looked up', async () => {
    mockTwin.mockRejectedValueOnce(new Error('db down'));
    expect((await noteOf(mention, 'USER_MENTIONED')).note).toBeUndefined();
  });

  it('a note signed with an earlier Spaces key is read while that key is listed', async () => {
    const { note } = await noteOf(mention);
    const next = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const before = { ...mockConfig.xyneClaw };
    Object.assign(mockConfig.xyneClaw, { delegationPrivateKey: next.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), delegationKeyId: 'spaces-2' });
    expect(readBotNote(note)).toBeNull();
    mockConfig.xyneClaw.delegationPublicKeys = JSON.stringify({ 'spaces-1': spaces.publicKey.export({ type: 'spki', format: 'pem' }).toString() });
    expect(readBotNote(note)).toEqual({ workspaceId: 'ws1' });
    Object.assign(mockConfig.xyneClaw, before);
  });

  it('a person\'s note names their workspace, for a day', () => {
    const note = personBotNote({ id: 'alice', workspaceId: 'ws1' })!;
    const { iat, exp } = JSON.parse(Buffer.from(note.split('.')[1]!, 'base64url').toString()) as { iat: number; exp: number };
    expect(exp - iat).toBe(86_400);
    expect(readBotNote(note)).toEqual({ workspaceId: 'ws1' });
    const long = { iss: 'xyne-spaces', aud: 'xyne-spaces-api', ws: 'ws1', kind: 'person', person: 'alice', iat, exp: iat + 2 * 86_400 };
    expect(readBotNote(signSpacesJwt(long, 'claw-bot-note+jwt'))).toBeNull();
  });

  it('a job ticket names the workspace and who approved the job, signed by the data plane only', () => {
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: 'xyne-claw-data-plane', aud: 'xyne-spaces-api', ws: 'ws1', om: 'om-1', job: 'job-1', iat: now, exp: now + 86_400 };
    const ticket = (over: object, typ = 'claw-job-ticket+jwt', key = dataPlane.privateKey) => signEs256({ ...claims, ...over }, key, 'data-plane-1', typ);
    expect(readBotNote(ticket({}))).toEqual({ workspaceId: 'ws1', orgMemberId: 'om-1' });
    for (const bad of [
      ticket({ exp: now + 2 * 86_400 }),
      ticket({ iat: now - 200, exp: now - 100 }),
      ticket({ aud: 'xyne-claw-auth' }),
      ticket({ iss: 'xyne-spaces' }),
      ticket({ om: undefined }),
      ticket({}, 'claw-preview-ticket+jwt'),
      ticket({ iss: 'xyne-spaces', kind: 'event' }, 'claw-bot-note+jwt'),
      ticket({}, 'claw-job-ticket+jwt', spaces.privateKey),
      signSpacesJwt(claims, 'claw-job-ticket+jwt'),
    ]) expect(readBotNote(bad)).toBeNull();
  });

  it('only an unchanged bot note is read as one', async () => {
    const { note } = await noteOf(mention);
    const [h, p, sig] = note.split('.') as [string, string, string];
    const other = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url').toString()), app: 'app2' })).toString('base64url');
    expect(readBotNote(`${h}.${other}.${sig}`)).toBeNull();
    expect(readBotNote(mintEventToken({ agent, eventType: 'X', body: '{}' }))).toBeNull();
    // The same claims as another kind of token.
    expect(readBotNote(signSpacesJwt(JSON.parse(Buffer.from(p, 'base64url').toString()), 'claw-app+jwt'))).toBeNull();
    expect(readBotNote(undefined)).toBeNull();
    expect(readBotNote('bnVsbA.bnVsbA.x')).toBeNull(); // null header and payload
  });
});
