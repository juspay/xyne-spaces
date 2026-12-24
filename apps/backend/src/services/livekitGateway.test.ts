import { createHash } from 'node:crypto';
import { AgentDispatchClient, RoomServiceClient, TokenVerifier, TwirpError } from 'livekit-server-sdk';

const LIVEKIT = 'wss://livekit.example.com';
const mockConfig = {
  livekit: { url: LIVEKIT, apiKey: 'ck', apiSecret: 'cs' },
  internal: { transitProxyEgressUrl: 'http://egress:3021', transitProxyEgressKeyVersion: 3, transitProxyEgressTimeoutMs: 15000 },
};
const mockSealEvent = jest.fn(async (input: unknown) => ({ sealed: JSON.stringify(input) }));
const mockGatewayAnswerFacts = jest.fn();
const mockGatewayAnswerUnreadable = jest.fn();
const mockComposeSafe = jest.fn();

jest.mock('@xyne/spec', () => ({ UnreadableString: class {}, openForEgress: (value: unknown) => value, jsonMergeTemplate: { name: 'jsonMerge' } }));
jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/services/otel/apiMetrics', () => ({ recordApiEgress: jest.fn() }));
// A LiveKit answer is never decrypted here: the provider has no decrypt.
jest.mock('@/services/encryption/provider', () => ({ getEncryptionProvider: () => ({ sealEvent: mockSealEvent }) }));
jest.mock('@/services/callAi/gatewayLlm', () => ({
  gatewayAnswerFacts: (...args: unknown[]) => mockGatewayAnswerFacts(...args),
  gatewayAnswerUnreadable: (...args: unknown[]) => mockGatewayAnswerUnreadable(...args),
  answerFact: (facts: Record<string, Record<string, unknown>>, path: string, name: string) =>
    typeof facts[path]?.[name] === 'string' ? facts[path][name] : undefined,
}));
jest.mock('@/services/encryption/unreadableBuilder', () => ({ composeSafe: (...args: unknown[]) => mockComposeSafe(...args) }));

import { createLiveKitClient, gatewayToken, gatewayVerifiesWebhook, mergeRoomMetadataSealed } from './livekitGateway';

const rooms = () => createLiveKitClient(RoomServiceClient);
const operation = (call: number) => (mockSealEvent.mock.calls[call][0] as { target: { operation: Record<string, unknown> } }).target.operation;

describe('createLiveKitClient', () => {
  const realFetch = global.fetch;
  const fetchMock = jest.fn();
  /** The gateway's answer: LiveKit's status, and its body with every string encrypted (numbers and booleans as they are). */
  const livekitAnswers = (status: number, body: unknown) => fetchMock.mockImplementation(async () => new Response(JSON.stringify({ status, body })));

  beforeEach(() => {
    jest.clearAllMocks();
    fetchMock.mockReset();
    global.fetch = fetchMock;
    mockConfig.internal.transitProxyEgressUrl = 'http://egress:3021';
    mockConfig.livekit = { url: LIVEKIT, apiKey: 'ck', apiSecret: 'cs' };
  });
  afterAll(() => {
    global.fetch = realFetch;
  });

  it('seals the call and reads only its facts: no name or metadata comes back', async () => {
    livekitAnswers(200, { rooms: [{ name: 'ENC:a', metadata: 'ENC:b', num_participants: 2 }] });
    mockGatewayAnswerFacts.mockResolvedValue({ 'rooms[0].name': { externalId: 'room-1' } });

    const [room] = await rooms().listRooms(['room-1']);

    expect(room).toMatchObject({ name: 'room-1', numParticipants: 2, metadata: '' });
    expect(mockGatewayAnswerFacts.mock.calls[0][0]).toBe('livekitRooms');
    expect(fetchMock.mock.calls[0][0]).toBe('http://egress:3021/deliver');
    expect(operation(0)).toEqual({ type: 'api', service: 'RoomService', method: 'ListRooms', timeoutSecs: expect.any(Number) });
  });

  it('reads participants and dispatches as ids, enum names, numbers and booleans', async () => {
    livekitAnswers(200, { participants: [{ identity: 'ENC:i', name: 'ENC:n', kind: 'ENC:k', tracks: [{ sid: 'ENC:s', source: 'ENC:src', muted: false }] }] });
    mockGatewayAnswerFacts.mockResolvedValue({
      'participants[0].identity': { externalId: 'user-1' },
      'participants[0].kind': { externalId: 'STANDARD' },
      'participants[0].tracks[0].sid': { externalId: 'TR_1' },
      'participants[0].tracks[0].source': { externalId: 'MICROPHONE' },
    });
    const [participant] = await rooms().listParticipants('room-1');
    expect(participant).toMatchObject({ identity: 'user-1', name: '', tracks: [{ sid: 'TR_1', muted: false }] });

    livekitAnswers(200, { id: 'ENC:d', room: 'ENC:r' });
    mockGatewayAnswerFacts.mockResolvedValue({ id: { externalId: 'AD_1' } });
    expect((await createLiveKitClient(AgentDispatchClient).createDispatch('room-1', 'agent')).id).toBe('AD_1');

    expect(mockGatewayAnswerFacts.mock.calls.map(([name]) => name)).toEqual(['livekitParticipants', 'livekitDispatch']);
  });

  it("reads a dispatch's worker and participant from LiveKit's proto field names", async () => {
    // LiveKit's Twirp JSON keeps the proto names; read as camelCase, the dispatch looked unclaimed.
    livekitAnswers(200, {
      agent_dispatches: [{ id: 'ENC:d', agent_name: 'ENC:a', state: { jobs: [{ state: { worker_id: 'ENC:w', participant_identity: 'ENC:p' } }] } }],
    });
    mockGatewayAnswerFacts.mockResolvedValue({
      'agentDispatches[0].id': { externalId: 'AD_1' },
      'agentDispatches[0].state.jobs[0].state.workerId': { externalId: 'W_1' },
      'agentDispatches[0].state.jobs[0].state.participantIdentity': { externalId: 'agent-AJ_1' },
    });

    const dispatch = await createLiveKitClient(AgentDispatchClient).getDispatch('AD_1', 'room-1');

    expect(dispatch?.state?.jobs[0]?.state).toMatchObject({ workerId: 'W_1', participantIdentity: 'agent-AJ_1' });
    expect((mockGatewayAnswerFacts.mock.calls[0][1] as { body: unknown }).body).toEqual({
      agentDispatches: [{ id: 'ENC:d', agentName: 'ENC:a', state: { jobs: [{ state: { workerId: 'ENC:w', participantIdentity: 'ENC:p' } }] } }],
    });
  });

  it('does not read the answer of a call whose answer the backend does not use', async () => {
    livekitAnswers(200, { sid: 'ENC:s', name: 'ENC:n', metadata: 'ENC:m' });
    await rooms().deleteRoom('room-1');
    expect(mockGatewayAnswerFacts).not.toHaveBeenCalled();
  });

  it("throws the SDK's error with LiveKit's code, never its message", async () => {
    livekitAnswers(404, { code: 'ENC:c', msg: 'ENC:m' });
    mockGatewayAnswerFacts.mockResolvedValue({ code: { externalId: 'not_found' } });
    const error = await rooms().deleteRoom('gone').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TwirpError);
    expect(error).toMatchObject({ status: 404, code: 'not_found', message: 'LiveKit answered 404' });
    expect(mockGatewayAnswerFacts.mock.calls[0][0]).toBe('livekitError');
  });

  it('keeps the status of an answer that is not LiveKit JSON', async () => {
    livekitAnswers(403, 'ENC:html');
    await expect(rooms().listRooms()).rejects.toMatchObject({ status: 403 });
    expect(mockGatewayAnswerFacts).not.toHaveBeenCalled();
  });

  it('fails when the gateway refuses the call, and never goes direct', async () => {
    fetchMock.mockResolvedValue(new Response('{"error":"Delivery failed (connect)"}', { status: 502 }));
    await expect(rooms().listRooms()).rejects.toThrow(/Egress gateway refused livekit.RoomService.ListRooms/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('merges room metadata sealed: read for the workspace, merged by compose, sent back without being read', async () => {
    const stored = { sealed: 'metadata' };
    const merged = { sealed: 'merged' };
    livekitAnswers(200, { rooms: [{ name: 'ENC:n', metadata: 'ENC:m' }] });
    mockGatewayAnswerUnreadable.mockResolvedValue({ facts: { 'rooms[0].name': { externalId: 'room-1' } }, sealed: { 'rooms[0].metadata': stored } });
    mockComposeSafe.mockResolvedValue({ value: merged });

    await expect(mergeRoomMetadataSealed('room-1', 'ws-1', { hostControlsVersion: 1 })).resolves.toBe(true);

    expect(mockGatewayAnswerUnreadable.mock.calls[0][0]).toBe('livekitRoomMetadata');
    expect(mockGatewayAnswerUnreadable.mock.calls[0][2]).toBe('ws-1');
    expect(mockComposeSafe).toHaveBeenCalledWith(
      { template: { name: 'jsonMerge' }, inputs: { json: stored, patch: { hostControlsVersion: 1 } } },
      { workspaceId: 'ws-1' },
    );
    expect(operation(1)).toMatchObject({ service: 'RoomService', method: 'UpdateRoomMetadata' });
    expect(mockSealEvent.mock.calls[1][0]).toMatchObject({ workspaceId: 'ws-1' });
  });

  it('says a room does not exist when ListRooms has no room of that name', async () => {
    livekitAnswers(200, { rooms: [] });
    mockGatewayAnswerUnreadable.mockResolvedValue({ facts: {}, sealed: {} });
    await expect(mergeRoomMetadataSealed('gone', 'ws-1', { a: 1 })).resolves.toBe(false);
    expect(mockComposeSafe).not.toHaveBeenCalled();
  });

  it('fails without the pair, and sends nothing', async () => {
    mockConfig.livekit.apiSecret = '';
    await expect(rooms().listRooms()).rejects.toThrow(/LiveKit needs/);
    await expect(gatewayToken({ type: 'agent-token' })).rejects.toThrow(/LiveKit needs/);
    expect(mockSealEvent).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('goes through the gateway for a local LiveKit too', async () => {
    mockConfig.livekit.url = 'ws://localhost:7880';
    livekitAnswers(200, {});
    await rooms().deleteRoom('room-1');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['http://egress:3021/deliver']);
  });
});

describe('signing by the gateway', () => {
  const realFetch = global.fetch;
  const fetchMock = jest.fn();
  const answers = (body: unknown) => fetchMock.mockImplementation(async () => new Response(JSON.stringify({ status: 200, body })));
  const seals = () => mockSealEvent.mock.calls.map(([input]) => input as Record<string, unknown>);

  beforeEach(() => {
    jest.clearAllMocks();
    fetchMock.mockReset();
    global.fetch = fetchMock;
    mockConfig.internal.transitProxyEgressUrl = 'http://egress:3021';
    // As in production: only the pair's ciphertext.
    mockConfig.livekit = { url: LIVEKIT, apiKey: 'ck', apiSecret: 'cs' };
  });
  afterAll(() => {
    global.fetch = realFetch;
  });

  it('sends an API call unsigned, with the ciphertext of the pair, to be signed by the gateway', async () => {
    answers({});
    await rooms().removeParticipant('room-1', 'user-1');
    expect(seals()).toEqual([
      {
        proxyClient: { role: 'egress', version: 3 },
        target: {
          type: 'livekit',
          apiKey: 'ck',
          apiSecret: 'cs',
          operation: { type: 'api', service: 'RoomService', method: 'RemoveParticipant', timeoutSecs: expect.any(Number) },
        },
        body: expect.stringContaining('"room":"room-1"'),
      },
    ]);
    expect(fetchMock.mock.calls[0][0]).toBe('http://egress:3021/deliver');
  });

  it("keeps LiveKit's error", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ status: 404, body: { code: 'ENC:c' } })));
    mockGatewayAnswerFacts.mockResolvedValue({ code: { externalId: 'not_found' } });
    await expect(rooms().deleteRoom('gone')).rejects.toMatchObject({ status: 404, code: 'not_found' });
  });

  it('gets its tokens from the gateway, and fails without one', async () => {
    answers({ token: 'signed' });
    await expect(gatewayToken({ type: 'agent-token' })).resolves.toBe('signed');
    expect(seals()[0].body).toBe('{}');
    answers({});
    await expect(gatewayToken({ type: 'agent-token' })).rejects.toThrow(/no agent-token/);
  });

  it('has a webhook checked by its hash, never sending the event', async () => {
    answers({ valid: true });
    await expect(gatewayVerifiesWebhook(Buffer.from('{"event":"room_started"}'), 'jwt')).resolves.toBe(true);
    expect(operation(0)).toEqual({ type: 'verify-webhook', token: 'jwt', bodySha256: createHash('sha256').update('{"event":"room_started"}').digest('base64') });
    expect(JSON.stringify(seals()[0])).not.toContain('room_started');
    answers({ valid: false });
    await expect(gatewayVerifiesWebhook(Buffer.from('{}'), 'forged')).resolves.toBe(false);
  });

  it('asks again when the check fails, and never takes a failure for an answer', async () => {
    fetchMock.mockRejectedValueOnce(new Error('connect')).mockResolvedValue(new Response(JSON.stringify({ status: 200, body: { valid: true } })));
    await expect(gatewayVerifiesWebhook(Buffer.from('{}'), 'jwt')).resolves.toBe(true);
    fetchMock.mockReset();
    fetchMock.mockRejectedValue(new Error('connect'));
    await expect(gatewayVerifiesWebhook(Buffer.from('{}'), 'jwt')).rejects.toThrow('connect');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe('without the gateway (nothing is encrypted)', () => {
  const realFetch = global.fetch;
  const fetchMock = jest.fn();
  const verify = (token: string) => new TokenVerifier('localkey', 'localsecret-at-least-32-characters-long').verify(token);

  beforeEach(() => {
    jest.clearAllMocks();
    fetchMock.mockReset();
    global.fetch = fetchMock;
    mockConfig.internal.transitProxyEgressUrl = '';
    mockConfig.livekit = { url: 'ws://livekit:7880', apiKey: 'localkey', apiSecret: 'localsecret-at-least-32-characters-long' };
  });
  afterAll(() => {
    global.fetch = realFetch;
  });

  it('signs a join token with the plain pair, with the publish sources it was given', async () => {
    const token = await gatewayToken({ type: 'join-token', room: 'room-1', identity: 'user-1', name: 'Ada', ttlSecs: 600, canPublishSources: ['microphone', 'screen_share'] });
    const claims = await verify(token);
    expect(claims).toMatchObject({ sub: 'user-1', name: 'Ada', video: { roomJoin: true, room: 'room-1', canPublish: true, canSubscribe: true } });
    expect(claims.video?.canPublishSources).toEqual(['microphone', 'screen_share']);
    expect(mockSealEvent).not.toHaveBeenCalled();
  });

  it('lets a join token with no publish sources publish nothing', async () => {
    const claims = await verify(await gatewayToken({ type: 'join-token', room: 'room-1', identity: 'user-1', ttlSecs: 600, canPublishSources: [] }));
    expect(claims.video?.canPublish).toBe(false);
  });

  it('signs the call agent its worker token', async () => {
    expect((await verify(await gatewayToken({ type: 'agent-token' }))).video).toMatchObject({ agent: true });
  });

  it('fails without the pair', async () => {
    mockConfig.livekit.apiSecret = '';
    await expect(gatewayToken({ type: 'agent-token' })).rejects.toThrow(/LiveKit needs/);
    await expect(gatewayVerifiesWebhook(Buffer.from('{}'), 'jwt')).rejects.toThrow(/LiveKit needs/);
  });

  it('checks a webhook with the plain pair: signed over this body, or not', async () => {
    const body = '{"event":"room_started"}';
    const { AccessToken } = jest.requireActual<typeof import('livekit-server-sdk')>('livekit-server-sdk');
    const signer = new AccessToken('localkey', 'localsecret-at-least-32-characters-long');
    signer.sha256 = createHash('sha256').update(body).digest('base64');
    const token = await signer.toJwt();
    await expect(gatewayVerifiesWebhook(Buffer.from(body), token)).resolves.toBe(true);
    await expect(gatewayVerifiesWebhook(Buffer.from('{"event":"room_finished"}'), token)).resolves.toBe(false);
    await expect(gatewayVerifiesWebhook(Buffer.from(body), 'forged')).resolves.toBe(false);
    expect(mockSealEvent).not.toHaveBeenCalled();
  });

  it('leaves the SDK client signing and sending its own calls', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
    await rooms().deleteRoom('room-1');
    const [url, init] = fetchMock.mock.calls[0] as [URL | string, RequestInit];
    expect(String(url)).toBe('http://livekit:7880/twirp/livekit.RoomService/DeleteRoom');
    expect((init.headers as Record<string, string>).Authorization).toMatch(/^Bearer /);
    expect(mockSealEvent).not.toHaveBeenCalled();
  });
});
