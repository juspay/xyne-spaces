jest.mock('@xyne/shared', () => ({ CallOrigin: { MEET_BOT: 'MEET_BOT' } }));
jest.mock('./base', () => ({ asSystem: jest.fn((_t: unknown, _r: unknown, fn: () => unknown) => fn()) }));
jest.mock('@/database/client', () => ({
  db: { call: { findUnique: jest.fn(), findFirst: jest.fn(), update: jest.fn() } },
}));

import { db } from '@/database/client';
import { sealedTranscriptSourceId, setMeetBotTranscriptSource } from './meetBotTranscriptSource';

const findUnique = db.call.findUnique as jest.Mock;
const findFirst = db.call.findFirst as jest.Mock;

beforeEach(() => jest.clearAllMocks());

describe("a Meet attendee's sealed transcript", () => {
  it("reads the carrier's when the carrier lists the call as delivered to", async () => {
    findUnique.mockResolvedValue({ workspaceId: 'ws', metadata: { meetBotTranscriptFrom: 'room-1' } });
    findFirst.mockResolvedValue({ metadata: { meetBot: { deliveredTo: ['gcal-a'] } } });

    await expect(sealedTranscriptSourceId('gcal-a')).resolves.toBe('room-1');
    // Only a bot carrier in the same workspace.
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { externalId: 'room-1', workspaceId: 'ws', callOrigin: 'MEET_BOT' } }),
    );
  });

  it("ignores a pointer the carrier doesn't back", async () => {
    findUnique.mockResolvedValue({ workspaceId: 'ws', metadata: { meetBotTranscriptFrom: 'room-1' } });
    findFirst.mockResolvedValue({ metadata: { meetBot: { deliveredTo: ['someone-else'] } } });
    await expect(sealedTranscriptSourceId('gcal-a')).resolves.toBe('gcal-a');

    findFirst.mockResolvedValue(null);
    await expect(sealedTranscriptSourceId('gcal-a')).resolves.toBe('gcal-a');
  });

  it('is the call itself without a pointer', async () => {
    findUnique.mockResolvedValue({ workspaceId: 'ws', metadata: {} });
    await expect(sealedTranscriptSourceId('call-1')).resolves.toBe('call-1');
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("points a call at the carrier, keeping the call's metadata", async () => {
    findUnique.mockResolvedValue({ metadata: { attendees: [], conversationId: 'c' } });
    await setMeetBotTranscriptSource({ id: 'a', externalId: 'gcal-a' }, 'room-1');
    expect((db.call.update as jest.Mock).mock.calls[0][0]).toEqual({
      where: { id: 'a' },
      data: { metadata: { attendees: [], conversationId: 'c', meetBotTranscriptFrom: 'room-1' } },
    });
  });
});
