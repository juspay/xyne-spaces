const mockLivekit = { listRooms: jest.fn(), generateAccessToken: jest.fn(), getServerUrl: () => 'wss://livekit' };
const mockCalls = { externalJoin: jest.fn(), findById: jest.fn(), findExternalParticipantById: jest.fn() };
const mockEncryption = { isServiceKeyedForJoin: jest.fn(), credentialsForJoin: jest.fn() };
class MockContractError extends Error {
  constructor(readonly status: number, readonly body: unknown) {
    super(String(status));
  }
}
jest.mock('@prisma/client', () => ({ Prisma: {} }));
jest.mock('@xyne/shared', () => ({ CallStatus: {}, InvitationResponse: { ACCEPTED: 'ACCEPTED' } }));
jest.mock('@xyne/spec', () => ({ api: {} }));
jest.mock('@/bypassAcl/base', () => ({ asService: (...args: unknown[]) => (args.at(-1) as () => unknown)() }));
jest.mock('@/bypassAcl/tenantUtils', () => ({ resolveWorkspaceIdFromModel: async () => 'workspace' }));
jest.mock('@/bypassAcl/callServices', () => ({ pinCallEncryptionKeyVersion: jest.fn() }));
jest.mock('@/config/env', () => ({ config: {} }));
jest.mock('@/database/client', () => ({ db: {} }));
jest.mock('@/database/repositories', () => ({ repositories: { calls: mockCalls } }));
jest.mock('@/framework/api', () => ({ ContractError: MockContractError }));
jest.mock('@/services/callEncryptionService', () => ({ callEncryptionService: mockEncryption }));
jest.mock('@/services/callInviteRoutingService', () => ({ callInviteRoutingService: {} }));
jest.mock('@/auth/core/tokens/externalCallTokenService', () => ({
  externalCallTokenService: { sign: () => 'cookie', generateToken: () => 'cookie' },
  extCallCookieName: () => 'name',
  extCallCookieOptions: () => ({}),
  clearExtCallCookie: jest.fn(),
}));
jest.mock('@/services/liveKitService', () => ({
  livekitService: mockLivekit,
  getHostControls: () => ({}),
  hasTurnedOffHostControl: () => false,
  allowedSourcesForHostControls: () => [],
}));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

import { externalJoinCallInCallWorkspace } from './callLobbyServices';

const input = {
  params: { externalId: 'room-1' },
  access: { lobby: { call: { callId: 'call-1', roomName: 'room-1', callType: 'VIDEO' }, callSession: { participantId: 'guest-1' }, clearCookie: false } },
} as unknown as Parameters<typeof externalJoinCallInCallWorkspace>[0];
const reply = { cookie: jest.fn(), header: jest.fn() } as unknown as Parameters<typeof externalJoinCallInCallWorkspace>[1];
const join = () => externalJoinCallInCallWorkspace(input, reply);

beforeEach(() => {
  jest.clearAllMocks();
  mockEncryption.isServiceKeyedForJoin.mockReturnValue(false);
  mockCalls.findExternalParticipantById.mockResolvedValue({ id: 'guest-1', response: 'ACCEPTED', metadata: null });
  mockCalls.externalJoin.mockResolvedValue({ id: 'guest-1', displayName: 'Guest', metadata: null });
  mockCalls.findById.mockResolvedValue(null);
  mockLivekit.generateAccessToken.mockResolvedValue('token');
});

it('gives an admitted guest a token for an open room', async () => {
  mockLivekit.listRooms.mockResolvedValue([{ name: 'room-1' }]);
  await expect(join()).resolves.toMatchObject({ token: 'token', externalId: 'room-1' });
});

it('refuses a guest when the room is not open: no token, not marked as joined', async () => {
  mockLivekit.listRooms.mockResolvedValue([]);
  await expect(join()).rejects.toMatchObject({ status: 409, body: { code: 'ROOM_NOT_OPEN' } });
  expect(mockCalls.externalJoin).not.toHaveBeenCalled();
  expect(mockLivekit.generateAccessToken).not.toHaveBeenCalled();
});

it('refuses with a 500 when LiveKit cannot be asked', async () => {
  mockLivekit.listRooms.mockRejectedValue(new Error('down'));
  await expect(join()).rejects.toMatchObject({ status: 500 });
  expect(mockLivekit.generateAccessToken).not.toHaveBeenCalled();
});

it('refuses a guest who was not admitted before asking LiveKit', async () => {
  mockCalls.findExternalParticipantById.mockResolvedValue({ id: 'guest-1', response: 'REQUESTED', metadata: null });
  await expect(join()).rejects.toMatchObject({ status: 403 });
  expect(mockLivekit.listRooms).not.toHaveBeenCalled();
});

it('keeps the key box check for an open room', async () => {
  mockLivekit.listRooms.mockResolvedValue([{ name: 'room-1' }]);
  mockCalls.findById.mockResolvedValue({ id: 'call-1' });
  mockEncryption.isServiceKeyedForJoin.mockReturnValue(true);
  await expect(join()).rejects.toMatchObject({ status: 409, body: { error: 'Call key not shared with this guest' } });
  expect(mockCalls.externalJoin).not.toHaveBeenCalled();
});
