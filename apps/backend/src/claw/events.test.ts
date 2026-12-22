import { generateKeyPairSync } from 'crypto';

const spaces = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const mockConfig = {
  xyneClaw: {
    delegationPrivateKey: spaces.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    delegationKeyId: 'spaces-1',
    servicePublicKeys: '',
    authUrl: 'http://claw-auth.internal:3003/',
  },
};
jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@xyne/shared', () => ({ UserType: { AGENT: 'AGENT' }, UserStatus: { ACTIVE: 'ACTIVE', INACTIVE: 'INACTIVE' } }));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock('@/database/client', () => ({ db: {} }));
jest.mock('@/database/tenant/context', () => ({ runAsSystem: (fn: () => unknown) => fn() }));
jest.mock('./runApproval', () => ({ runApprovalFor: jest.fn(async () => undefined) }));

import { UnreadableString } from '@xyne/spec';
import { verifyEs256, spacesPublicKey } from './jwt';
import { agentEventUrl, agentFlowActionUrl, bodyHash, dispatchAgentEvent, mintEventToken, postAgentFlowAction } from './events';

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

  describe('while claw-auth is unavailable', () => {
    const event = { eventType: 'DM', payload: { userId: 'alice', workspaceId: 'ws1', content: 'hi' }, timestamp: 't' } as never;
    const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    const unavailable = () => answer(503, { success: false, error: 'Service authentication unavailable' });
    let fetchMock: jest.SpyInstance;
    beforeEach(() => {
      jest.useFakeTimers();
      fetchMock = jest.spyOn(global, 'fetch');
    });
    afterEach(() => {
      fetchMock.mockRestore();
      jest.useRealTimers();
    });

    it('sends the event again, with a new token each time, until it is taken', async () => {
      fetchMock.mockResolvedValueOnce(unavailable()).mockResolvedValueOnce(unavailable()).mockResolvedValueOnce(answer(200, { ok: true }));
      const sent = dispatchAgentEvent(agent, event);
      await jest.advanceTimersByTimeAsync(15_000);
      expect((await sent).status).toBe(200);
      const calls = fetchMock.mock.calls.map(([, init]) => init as RequestInit);
      expect(new Set(calls.map((c) => c.body)).size).toBe(1);
      expect(new Set(calls.map((c) => decode((c.headers as Record<string, string>)['x-spaces-event']!).jti)).size).toBe(3);
    });

    it('gives up after two minutes', async () => {
      fetchMock.mockImplementation(async () => unavailable());
      const sent = expect(dispatchAgentEvent(agent, event)).rejects.toThrow('status 503');
      await jest.advanceTimersByTimeAsync(130_000);
      await sent;
    });

    it('sends once when anything else fails', async () => {
      fetchMock.mockImplementation(async () => answer(503, { error: 'busy' }));
      await expect(dispatchAgentEvent(agent, event)).rejects.toThrow('status 503');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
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
});
