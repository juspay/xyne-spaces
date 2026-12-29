import { createHash } from 'node:crypto';
import { AccessToken, AgentDispatchClient, RoomServiceClient, TokenVerifier, TwirpError } from 'livekit-server-sdk';

const LIVEKIT = 'wss://livekit.example.com';
const mockConfig = {
  enc: { enableDbEncryption: true },
  livekit: { url: LIVEKIT, apiKey: 'ck', apiSecret: 'cs' } as { url: string; apiKey: string; apiSecret: string; webhookApiKey?: string; webhookApiSecret?: string },
  internal: { transitProxyEgressUrl: 'http://egress:3021', transitProxyEgressKeyVersion: 3, transitProxyEgressTimeoutMs: 15000 },
};
const mockSealEvent = jest.fn(async (input: unknown) => ({ sealed: JSON.stringify(input) }));
const mockAnswerLivekit = jest.fn();
const mockGatewayAnswerFacts = jest.fn();
const mockGatewayAnswerUnreadable = jest.fn();
const mockComposeSafe = jest.fn();

jest.mock('@xyne/spec', () => ({ UnreadableString: class {}, openForEgress: (value: unknown) => value, jsonMergeTemplate: { name: 'jsonMerge' } }));
jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/services/otel/apiMetrics', () => ({ recordApiEgress: jest.fn() }));
// A LiveKit answer is never decrypted here: the provider has no decrypt.
jest.mock('@/services/encryption/provider', () => ({ getEncryptionProvider: () => ({ sealEvent: mockSealEvent, answerLivekit: mockAnswerLivekit }) }));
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

  it.each([
    ['the gateway', () => (mockConfig.internal.transitProxyEgressUrl = '')],
    ['the pair', () => (mockConfig.livekit.apiSecret = '')],
  ])('with encryption on, fails without %s, and sends nothing', async (_case, arrange) => {
    arrange();
    await expect(rooms().listRooms()).rejects.toThrow(/LiveKit needs/);
    await expect(gatewayToken({ type: 'agent-token' })).rejects.toThrow(/LiveKit needs/);
    expect(mockSealEvent).not.toHaveBeenCalled();
    expect(mockAnswerLivekit).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('goes through the gateway for a local LiveKit too', async () => {
    mockConfig.livekit.url = 'ws://localhost:7880';
    livekitAnswers(200, {});
    await rooms().deleteRoom('room-1');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['http://egress:3021/deliver']);
  });
});

describe('signing by the encryption service', () => {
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

  it('sends an API call unsigned, with the ciphertext of the pair, to be signed inside the seal', async () => {
    answers({});
    await rooms().removeParticipant('room-1', 'user-1');
    expect(seals()).toEqual([
      {
        proxyClient: { role: 'egress', version: 3 },
        target: {
          type: 'livekit',
          url: 'https://livekit.example.com',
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

  it('gets its tokens from the encryption service, never from the gateway, and fails without one', async () => {
    mockAnswerLivekit.mockResolvedValueOnce({ token: 'signed' });
    await expect(gatewayToken({ type: 'agent-token' })).resolves.toBe('signed');
    expect(mockAnswerLivekit).toHaveBeenCalledWith({
      proxyClient: { role: 'egress', version: 3 },
      target: { type: 'livekit', url: 'https://livekit.example.com', apiKey: 'ck', apiSecret: 'cs', operation: { type: 'agent-token' } },
      body: '{}',
    });
    mockAnswerLivekit.mockResolvedValueOnce({});
    await expect(gatewayToken({ type: 'agent-token' })).rejects.toThrow(/No agent-token/);
    expect(mockSealEvent).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts a webhook only when its body has the hash LiveKit signed, never sending the event', async () => {
    const body = Buffer.from('{"event":"room_started"}');
    mockAnswerLivekit.mockResolvedValue({ signedBodySha256: createHash('sha256').update(body).digest('base64') });
    await expect(gatewayVerifiesWebhook(body, 'jwt')).resolves.toBe(true);
    expect(mockAnswerLivekit.mock.calls[0][0]).toMatchObject({ target: { operation: { type: 'verify-webhook', token: 'jwt' } }, body: '{}' });
    await expect(gatewayVerifiesWebhook(Buffer.from('{}'), 'jwt')).resolves.toBe(false);
    mockAnswerLivekit.mockResolvedValue({ signedBodySha256: null });
    await expect(gatewayVerifiesWebhook(body, 'forged')).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks again when the check fails, and never takes a failure for an answer', async () => {
    const body = Buffer.from('{}');
    mockAnswerLivekit.mockReset();
    mockAnswerLivekit.mockRejectedValueOnce(new Error('connect')).mockResolvedValue({ signedBodySha256: createHash('sha256').update(body).digest('base64') });
    await expect(gatewayVerifiesWebhook(body, 'jwt')).resolves.toBe(true);
    for (const unusable of [{}, { signedBodySha256: '' }]) {
      mockAnswerLivekit.mockReset();
      mockAnswerLivekit.mockResolvedValue(unusable);
      await expect(gatewayVerifiesWebhook(body, 'jwt')).rejects.toThrow(/No webhook check/);
      expect(mockAnswerLivekit).toHaveBeenCalledTimes(3);
    }
  });
});

describe('with no gateway and encryption off', () => {
  const realFetch = global.fetch;
  const fetchMock = jest.fn();
  const pair = { apiKey: 'localkey', apiSecret: 'a-local-secret-of-32-characters-x' };
  const claimsOf = (token: string) => new TokenVerifier(pair.apiKey, pair.apiSecret).verify(token);
  const bearer = () => (fetchMock.mock.calls[0][1].headers.Authorization as string).replace('Bearer ', '');

  beforeEach(() => {
    jest.clearAllMocks();
    fetchMock.mockReset();
    global.fetch = fetchMock;
    mockConfig.enc.enableDbEncryption = false;
    mockConfig.internal.transitProxyEgressUrl = '';
    mockConfig.livekit = { url: 'ws://livekit:7880', ...pair };
  });
  afterAll(() => {
    global.fetch = realFetch;
    mockConfig.enc.enableDbEncryption = true;
    mockConfig.internal.transitProxyEgressUrl = 'http://egress:3021';
    mockConfig.livekit = { url: LIVEKIT, apiKey: 'ck', apiSecret: 'cs' };
  });

  it('fails with a clear error when the pair is KMS ciphertext, and sends nothing', async () => {
    const before = process.env.SECRETS_KMS_KEY_NAME;
    process.env.SECRETS_KMS_KEY_NAME = 'projects/p/key';
    try {
      await expect(rooms().listRooms()).rejects.toThrow(/TRANSIT_PROXY_EGRESS_URL when SECRETS_KMS_KEY_NAME is set/);
      await expect(gatewayToken({ type: 'agent-token' })).rejects.toThrow(/TRANSIT_PROXY_EGRESS_URL when SECRETS_KMS_KEY_NAME is set/);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      if (before === undefined) delete process.env.SECRETS_KMS_KEY_NAME;
      else process.env.SECRETS_KMS_KEY_NAME = before;
    }
  });

  it('signs a join token for one room', async () => {
    const claims = await claimsOf(
      await gatewayToken({ type: 'join-token', room: 'r', identity: 'u', name: 'N', ttlSecs: 600, canPublishSources: ['microphone', 'screen_share'] }),
    );
    expect(claims).toMatchObject({ sub: 'u', name: 'N' });
    expect(claims.exp! - claims.nbf!).toBe(600);
    expect(claims.video).toEqual({
      roomJoin: true, room: 'r', canPublish: true, canSubscribe: true, canPublishData: true, canPublishSources: ['microphone', 'screen_share'],
    });
    const listener = await claimsOf(await gatewayToken({ type: 'join-token', room: 'r', identity: 'u', ttlSecs: 600, canPublishSources: [] }));
    expect(listener.video).toMatchObject({ canPublish: false });
    expect(mockSealEvent).not.toHaveBeenCalled();
  });

  it.each([{ room: '' }, { identity: '' }, { ttlSecs: 0 }, { ttlSecs: 86400 }, { canPublishSources: ['all'] }])('refuses a join token the gateway refuses: %j', async (bad) => {
    await expect(gatewayToken({ type: 'join-token', room: 'r', identity: 'u', ttlSecs: 600, ...bad })).rejects.toThrow();
  });

  it('signs an agent token that only registers an agent', async () => {
    expect((await claimsOf(await gatewayToken({ type: 'agent-token' }))).video).toEqual({ agent: true });
  });

  it("calls LiveKit's API directly, with only the permission the method needs", async () => {
    fetchMock.mockImplementation(async () => new Response('{}'));
    await rooms().removeParticipant('room-1', 'user-1');
    expect(fetchMock.mock.calls[0][0]).toBe('http://livekit:7880/twirp/livekit.RoomService/RemoveParticipant');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ room: 'room-1', identity: 'user-1' });
    expect((await claimsOf(bearer())).video).toEqual({ roomAdmin: true, room: 'room-1' });
    expect(mockSealEvent).not.toHaveBeenCalled();
  });

  it('reads the answer as not from the gateway, and keeps an error status', async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ rooms: [{ name: 'room-1', num_participants: 2 }] })));
    mockGatewayAnswerFacts.mockResolvedValue({ 'rooms[0].name': { externalId: 'room-1' } });
    expect(await rooms().listRooms()).toMatchObject([{ name: 'room-1', numParticipants: 2 }]);
    expect(mockGatewayAnswerFacts.mock.calls[0][1]).toMatchObject({ status: 200, viaGateway: false });

    fetchMock.mockImplementation(async () => new Response('<html>', { status: 502 }));
    await expect(rooms().listRooms()).rejects.toMatchObject({ status: 502 });
  });

  it('refuses a method the gateway does not call', async () => {
    await expect(rooms().updateSubscriptions('room-1', 'u1', ['TR_1'], true)).rejects.toThrow(/Not a LiveKit method/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends a data message only to the voice agents it names', async () => {
    await expect(rooms().sendData('room-1', new Uint8Array(), 0)).rejects.toThrow(/voice agents/);
    await expect(rooms().sendData('room-1', new Uint8Array(), 0, { destinationIdentities: ['user-1'] })).rejects.toThrow(/voice agents/);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockImplementation(async () => new Response('{}'));
    await rooms().sendData('room-1', new Uint8Array(), 0, { destinationIdentities: ['agent-voice-xyne-colleague-AJ_1'] });
    expect(fetchMock.mock.calls[0][0]).toBe('http://livekit:7880/twirp/livekit.RoomService/SendData');
    expect((await claimsOf(bearer())).video).toEqual({ roomAdmin: true, room: 'room-1' });
  });

  it('accepts only a webhook LiveKit signed over this body', async () => {
    const body = Buffer.from('{"event":"room_started"}');
    const signed = async (secret: string) => {
      const token = new AccessToken(pair.apiKey, secret);
      token.sha256 = createHash('sha256').update(body).digest('base64');
      return token.toJwt();
    };
    await expect(gatewayVerifiesWebhook(body, await signed(pair.apiSecret))).resolves.toBe(true);
    await expect(gatewayVerifiesWebhook(Buffer.from('{}'), await signed(pair.apiSecret))).resolves.toBe(false);
    await expect(gatewayVerifiesWebhook(body, await signed('another-secret'))).resolves.toBe(false);
    await expect(gatewayVerifiesWebhook(body, 'not a token')).resolves.toBe(false);
  });

  it("accepts a webhook signed with the webhooks' own pair or the main one, and no other", async () => {
    mockConfig.livekit = { ...mockConfig.livekit, webhookApiKey: 'webhook-key', webhookApiSecret: 'webhook-secret' };
    const body = Buffer.from('{"event":"room_started"}');
    const signed = async (key: string, secret: string) => {
      const token = new AccessToken(key, secret);
      token.sha256 = createHash('sha256').update(body).digest('base64');
      return token.toJwt();
    };
    await expect(gatewayVerifiesWebhook(body, await signed('webhook-key', 'webhook-secret'))).resolves.toBe(true);
    await expect(gatewayVerifiesWebhook(body, await signed(pair.apiKey, pair.apiSecret))).resolves.toBe(true);
    await expect(gatewayVerifiesWebhook(Buffer.from('{}'), await signed('webhook-key', 'webhook-secret'))).resolves.toBe(false);
    await expect(gatewayVerifiesWebhook(body, await signed('webhook-key', pair.apiSecret))).resolves.toBe(false);
  });

  it('uses the encryption service when there is a gateway', async () => {
    mockConfig.internal.transitProxyEgressUrl = 'http://egress:3021';
    mockAnswerLivekit.mockResolvedValueOnce({ token: 'signed' });
    await expect(gatewayToken({ type: 'agent-token' })).resolves.toBe('signed');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
