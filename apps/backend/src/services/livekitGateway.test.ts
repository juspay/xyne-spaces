import { createHash } from 'node:crypto';
import { AgentDispatchClient, EgressClient, RoomServiceClient, TwirpError } from 'livekit-server-sdk';

const LIVEKIT = 'wss://livekit.example.com';
const mockConfig = {
  livekit: { url: LIVEKIT, apiKey: 'key', apiSecret: 'secret', signing: 'local', sealedApiKey: '', sealedApiSecret: '' },
  enc: { enableDbEncryption: true },
  internal: { transitProxyEgressUrl: 'http://egress:3021', transitProxyEgressKeyVersion: 3, transitProxyEgressTimeoutMs: 15000 },
};
const mockSealEvent = jest.fn(async (input: unknown) => ({ sealed: JSON.stringify(input) }));
const mockSealLivekit = jest.fn(async (input: unknown) => ({ sealed: JSON.stringify(input) }));
const mockGatewayAnswerFacts = jest.fn();
const mockGatewayAnswerUnreadable = jest.fn();
const mockComposeSafe = jest.fn();

jest.mock('@xyne/spec', () => ({ UnreadableString: class {}, openForEgress: (value: unknown) => value, jsonMergeTemplate: { name: 'jsonMerge' } }));
jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/services/otel/apiMetrics', () => ({ recordApiEgress: jest.fn() }));
// A LiveKit answer is never decrypted here: the provider has no decrypt.
jest.mock('@/services/encryption/provider', () => ({ getEncryptionProvider: () => ({ sealEvent: mockSealEvent, sealLivekit: mockSealLivekit }) }));
jest.mock('@/services/callAi/gatewayLlm', () => ({
  gatewayAnswerFacts: (...args: unknown[]) => mockGatewayAnswerFacts(...args),
  gatewayAnswerUnreadable: (...args: unknown[]) => mockGatewayAnswerUnreadable(...args),
  answerFact: (facts: Record<string, Record<string, unknown>>, path: string, name: string) =>
    typeof facts[path]?.[name] === 'string' ? facts[path][name] : undefined,
}));
jest.mock('@/services/encryption/unreadableBuilder', () => ({ composeSafe: (...args: unknown[]) => mockComposeSafe(...args) }));

import { createLiveKitClient, gatewayToken, gatewayVerifiesWebhook, mergeRoomMetadataSealed } from './livekitGateway';

const rooms = () => createLiveKitClient(RoomServiceClient);
const target = (call: number) => (mockSealEvent.mock.calls[call][0] as { target: Record<string, unknown> }).target;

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
    mockConfig.enc.enableDbEncryption = true;
    mockConfig.livekit.url = LIVEKIT;
  });
  afterAll(() => {
    global.fetch = realFetch;
  });

  it('seals the call and reads only its facts: no name or metadata comes back', async () => {
    livekitAnswers(200, { rooms: [{ name: 'ENC:a', metadata: 'ENC:b', numParticipants: 2 }] });
    mockGatewayAnswerFacts.mockResolvedValue({ 'rooms[0].name': { externalId: 'room-1' } });

    const [room] = await rooms().listRooms(['room-1']);

    expect(room).toMatchObject({ name: 'room-1', numParticipants: 2, metadata: '' });
    expect(mockGatewayAnswerFacts.mock.calls[0][0]).toBe('livekitRooms');
    expect(fetchMock.mock.calls[0][0]).toBe('http://egress:3021/deliver');
    // Every string of the answer encrypted on its own, never the answer as one text.
    expect(target(0)).toEqual({
      type: 'request',
      url: 'https://livekit.example.com/twirp/livekit.RoomService/ListRooms',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: expect.stringMatching(/^Bearer /) },
      timeoutSecs: expect.any(Number),
    });
  });

  it('reads participants, dispatches and recordings as ids, enum names, numbers and booleans', async () => {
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

    livekitAnswers(200, { items: [] });
    mockGatewayAnswerFacts.mockResolvedValue({});
    await createLiveKitClient(EgressClient).listEgress({ egressId: 'EG_1' });

    expect(mockGatewayAnswerFacts.mock.calls.map(([name]) => name)).toEqual(['livekitParticipants', 'livekitDispatch', 'livekitEgressList']);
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
    expect(target(1).url).toBe('https://livekit.example.com/twirp/livekit.RoomService/UpdateRoomMetadata');
  });

  it('says a room does not exist when ListRooms has no room of that name', async () => {
    livekitAnswers(200, { rooms: [] });
    mockGatewayAnswerUnreadable.mockResolvedValue({ facts: {}, sealed: {} });
    await expect(mergeRoomMetadataSealed('gone', 'ws-1', { a: 1 })).resolves.toBe(false);
    expect(mockComposeSafe).not.toHaveBeenCalled();
  });

  it.each([
    ['the gateway is off', () => (mockConfig.internal.transitProxyEgressUrl = '')],
    ['its answers cannot be opened', () => (mockConfig.enc.enableDbEncryption = false)],
    ['LiveKit is local', () => (mockConfig.livekit.url = 'ws://localhost:7880')],
  ])('stays direct when %s', async (_case, arrange) => {
    arrange();
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ rooms: [] })));
    await rooms().listRooms();
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${mockConfig.livekit.url.replace('ws', 'http')}/twirp/livekit.RoomService/ListRooms`);
    expect(mockSealEvent).not.toHaveBeenCalled();
  });
});

describe('LIVEKIT_SIGNING=gateway', () => {
  const realFetch = global.fetch;
  const fetchMock = jest.fn();
  const answers = (body: unknown) => fetchMock.mockImplementation(async () => new Response(JSON.stringify({ status: 200, body })));
  const seals = () => mockSealLivekit.mock.calls.map(([input]) => input as Record<string, unknown>);

  beforeEach(() => {
    jest.clearAllMocks();
    fetchMock.mockReset();
    global.fetch = fetchMock;
    mockConfig.internal.transitProxyEgressUrl = 'http://egress:3021';
    mockConfig.enc.enableDbEncryption = true;
    // As in production: this process has no pair, only its ciphertext.
    mockConfig.livekit = { url: LIVEKIT, apiKey: '', apiSecret: '', signing: 'gateway', sealedApiKey: 'ck', sealedApiSecret: 'cs' };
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
        apiKey: 'ck',
        apiSecret: 'cs',
        operation: { type: 'api', service: 'RoomService', method: 'RemoveParticipant', timeoutSecs: expect.any(Number) },
        body: expect.stringContaining('"room":"room-1"'),
      },
    ]);
    expect(mockSealEvent).not.toHaveBeenCalled();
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
    expect(seals()[0]).not.toHaveProperty('body');
    answers({});
    await expect(gatewayToken({ type: 'agent-token' })).rejects.toThrow(/no agent-token/);
  });

  it('has a webhook checked by its hash, never sending the event', async () => {
    answers({ valid: true });
    await expect(gatewayVerifiesWebhook(Buffer.from('{"event":"room_started"}'), 'jwt')).resolves.toBe(true);
    expect(seals()[0].operation).toEqual({ type: 'verify-webhook', token: 'jwt', bodySha256: createHash('sha256').update('{"event":"room_started"}').digest('base64') });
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
