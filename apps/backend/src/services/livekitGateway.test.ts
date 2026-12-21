import { AgentDispatchClient, EgressClient, RoomServiceClient, TwirpError } from 'livekit-server-sdk';

const LIVEKIT = 'wss://livekit.example.com';
const mockConfig = {
  livekit: { url: LIVEKIT, apiKey: 'key', apiSecret: 'secret' },
  enc: { apiClientEncryptionEnabled: true },
  internal: { transitProxyEgressUrl: 'http://egress:3021', transitProxyEgressKeyVersion: 3, transitProxyEgressTimeoutMs: 15000 },
};
const mockSealEvent = jest.fn(async (input: unknown) => ({ sealed: JSON.stringify(input) }));
const mockDecryptRequest = jest.fn(async (answer: { body: string }, _caller: unknown) => ({ body: answer.body.replace(/^sealed:/, '') }));

jest.mock('@xyne/spec', () => ({ UnreadableString: class {}, openForEgress: (value: unknown) => value }));
jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/services/otel/apiMetrics', () => ({ recordApiEgress: jest.fn() }));
jest.mock('@/services/encryption/provider', () => ({
  getEncryptionProvider: () => ({ sealEvent: mockSealEvent, decryptRequest: mockDecryptRequest }),
}));

import { createLiveKitClient } from './livekitGateway';

const rooms = () => createLiveKitClient(RoomServiceClient);

describe('createLiveKitClient', () => {
  const realFetch = global.fetch;
  const fetchMock = jest.fn();
  /** The gateway's answer: LiveKit's status, and its body as one encrypted string. */
  const livekitAnswers = (status: number, body: string) =>
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ status, body: `sealed:${body}` })));

  beforeEach(() => {
    jest.clearAllMocks();
    fetchMock.mockReset();
    global.fetch = fetchMock;
    mockConfig.internal.transitProxyEgressUrl = 'http://egress:3021';
    mockConfig.enc.apiClientEncryptionEnabled = true;
    mockConfig.livekit.url = LIVEKIT;
  });
  afterAll(() => {
    global.fetch = realFetch;
  });

  it('seals the call to LiveKit and reads its answer', async () => {
    livekitAnswers(200, JSON.stringify({ rooms: [{ name: 'room-1', metadata: '{"callType":"VIDEO"}', num_participants: 2 }] }));

    const [room] = await rooms().listRooms(['room-1']);

    expect(room).toMatchObject({ name: 'room-1', metadata: '{"callType":"VIDEO"}', numParticipants: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('http://egress:3021/deliver');
    expect(mockSealEvent).toHaveBeenCalledWith({
      proxyClient: { role: 'egress', version: 3 },
      body: JSON.stringify({ names: ['room-1'] }),
      target: {
        type: 'request',
        url: 'https://livekit.example.com/twirp/livekit.RoomService/ListRooms',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: expect.stringMatching(/^Bearer /) },
        timeoutSecs: expect.any(Number),
        replyAsText: true,
      },
    });
    expect(mockDecryptRequest.mock.calls[0][1]).toEqual({ proxyClient: { role: 'egress', version: 3 } });
  });

  it('reaches agent dispatch and recording the same way', async () => {
    livekitAnswers(200, JSON.stringify({ id: 'AD_1', room: 'room-1' }));
    const dispatch = await createLiveKitClient(AgentDispatchClient).createDispatch('room-1', 'agent');
    expect(dispatch.id).toBe('AD_1');

    livekitAnswers(200, JSON.stringify({ items: [] }));
    await createLiveKitClient(EgressClient).listEgress({ egressId: 'EG_1' });

    const urls = mockSealEvent.mock.calls.map(([input]) => (input as { target: { url: string } }).target.url);
    expect(urls).toEqual([
      'https://livekit.example.com/twirp/livekit.AgentDispatchService/CreateDispatch',
      'https://livekit.example.com/twirp/livekit.Egress/ListEgress',
    ]);
  });

  it("throws the SDK's error for a LiveKit error", async () => {
    livekitAnswers(404, JSON.stringify({ code: 'not_found', msg: 'room does not exist' }));
    const error = await rooms().deleteRoom('gone').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TwirpError);
    expect(error).toMatchObject({ status: 404, code: 'not_found', message: 'room does not exist' });
  });

  it('keeps the status of an answer that is not LiveKit JSON', async () => {
    livekitAnswers(403, '<html>Forbidden</html>');
    await expect(rooms().listRooms()).rejects.toMatchObject({ status: 403 });
  });

  it('fails when the gateway refuses the call, and never goes direct', async () => {
    fetchMock.mockResolvedValue(new Response('{"error":"Delivery failed (connect)"}', { status: 502 }));
    await expect(rooms().listRooms()).rejects.toThrow(/Egress gateway refused livekit.RoomService.ListRooms/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the gateway is off', () => (mockConfig.internal.transitProxyEgressUrl = '')],
    ['its answers cannot be opened', () => (mockConfig.enc.apiClientEncryptionEnabled = false)],
    ['LiveKit is local', () => (mockConfig.livekit.url = 'ws://localhost:7880')],
  ])('stays direct when %s', async (_case, arrange) => {
    arrange();
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ rooms: [] })));
    await rooms().listRooms();
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${mockConfig.livekit.url.replace('ws', 'http')}/twirp/livekit.RoomService/ListRooms`);
    expect(mockSealEvent).not.toHaveBeenCalled();
  });
});
