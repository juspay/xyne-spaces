const mockLivekit = {
  resolveAgentNameForUser: jest.fn(),
  createRoom: jest.fn(),
  dispatchTranscriptionAgentForCall: jest.fn(),
};
const mockUpdate = jest.fn();
jest.mock('@xyne/shared', () => ({ CallStatus: { SCHEDULED: 'SCHEDULED' } }));
jest.mock('@/services/liveKitService', () => ({ livekitService: mockLivekit, LIVEKIT_ROOM_MAX_PARTICIPANTS: 500 }));
jest.mock('@/database/repositories', () => ({ repositories: { calls: { update: (...args: unknown[]) => mockUpdate(...args) } } }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

import { openCallRoom } from './callRoom';

const call = {
  id: 'call-id',
  externalId: 'room-1',
  channelId: 'channel-1',
  createdByUserId: 'creator',
  status: 'ACTIVE',
  metadata: { e2ee: { enabled: true, keyVersion: 2 } },
} as unknown as Parameters<typeof openCallRoom>[0];
const roomMetadata = () => JSON.parse(mockLivekit.createRoom.mock.calls[0][0].metadata);

beforeEach(() => jest.clearAllMocks());

it("creates the call's room with its limit, sends the creator's agent, and keeps the call's metadata", async () => {
  mockLivekit.resolveAgentNameForUser.mockResolvedValue('agent');
  mockLivekit.dispatchTranscriptionAgentForCall.mockResolvedValue({ dispatchId: 'AD_1' });
  await openCallRoom(call);
  expect(mockLivekit.resolveAgentNameForUser).toHaveBeenCalledWith('creator', { roomName: 'room-1' });
  expect(mockLivekit.createRoom).toHaveBeenCalledWith(expect.objectContaining({ name: 'room-1', maxParticipants: 500, emptyTimeout: 120 }));
  expect(roomMetadata()).toEqual({ channelId: 'channel-1', createdBy: 'creator', agentName: 'agent' });
  expect(mockUpdate).toHaveBeenCalledWith('call-id', {
    metadata: { e2ee: { enabled: true, keyVersion: 2 }, agentName: 'agent', dispatchId: 'AD_1', dispatchStatus: 'dispatched' },
  });
});

it('still opens the room when no agent is configured', async () => {
  mockLivekit.resolveAgentNameForUser.mockResolvedValue(null);
  await openCallRoom({ ...call, status: 'SCHEDULED' } as typeof call);
  expect(roomMetadata()).toEqual({ channelId: 'channel-1', createdBy: 'creator', scheduledCallId: 'call-id' });
  expect(mockLivekit.dispatchTranscriptionAgentForCall).not.toHaveBeenCalled();
  expect(mockUpdate).not.toHaveBeenCalled();
});
