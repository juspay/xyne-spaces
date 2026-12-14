jest.mock('@xyne/shared', () => ({ CallOrigin: { MEET_BOT: 'MEET_BOT' } }));
jest.mock('./base', () => ({
  inWorkspace: jest.fn((_t: unknown, _r: unknown, _s: unknown, fn: () => unknown) => fn()),
}));
jest.mock('@/database/tenant/context', () => ({ currentWorkspaceScope: jest.fn(() => null) }));
jest.mock('@/database/client', () => ({
  db: { call: { findUnique: jest.fn(), findFirst: jest.fn(), updateMany: jest.fn() } },
}));

import { db } from '@/database/client';
import { inWorkspace } from './base';
import { sealedTranscriptSourceId, setMeetBotTranscriptSource } from './meetBotTranscriptSource';

const findUnique = db.call.findUnique as jest.Mock;
const findFirst = db.call.findFirst as jest.Mock;

beforeEach(() => jest.clearAllMocks());

describe("a Meet attendee's sealed transcript", () => {
  it("reads the carrier's when the carrier lists the call as delivered to", async () => {
    findUnique.mockResolvedValue({ workspaceId: 'ws', metadata: { meetBotTranscriptFrom: 'room-1' } });
    findFirst.mockResolvedValue({ metadata: { meetBot: { deliveredTo: ['gcal-a'] } } });

    await expect(sealedTranscriptSourceId('gcal-a')).resolves.toBe('room-1');
    // The call is read plainly (the caller's own access); only the carrier in the call's workspace.
    expect(findUnique).toHaveBeenCalledWith({ where: { externalId: 'gcal-a' }, select: { workspaceId: true, metadata: true } });
    expect((inWorkspace as jest.Mock).mock.calls[0][2]).toMatchObject({ userId: 'meet-bot', workspaceId: 'ws' });
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { externalId: 'room-1', workspaceId: 'ws', callOrigin: 'MEET_BOT' } }),
    );
  });

  it("ignores a pointer the carrier doesn't back", async () => {
    findUnique.mockResolvedValue({ workspaceId: 'ws', metadata: { meetBotTranscriptFrom: 'room-1' } });
    findFirst.mockResolvedValueOnce({ metadata: { meetBot: { deliveredTo: ['someone-else'] } } });
    await expect(sealedTranscriptSourceId('gcal-a')).resolves.toBe('gcal-a');

    findFirst.mockResolvedValueOnce(null);
    await expect(sealedTranscriptSourceId('gcal-a')).resolves.toBe('gcal-a');
  });

  it('is the call itself without a pointer, or when the caller cannot read the call', async () => {
    findUnique.mockResolvedValue({ workspaceId: 'ws', metadata: {} });
    await expect(sealedTranscriptSourceId('call-1')).resolves.toBe('call-1');

    findUnique.mockResolvedValue(null);
    await expect(sealedTranscriptSourceId('call-2')).resolves.toBe('call-2');
    expect(inWorkspace).not.toHaveBeenCalled();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("points a call at the carrier in the call's workspace, keeping its metadata", async () => {
    findFirst.mockResolvedValue({ metadata: { attendees: [], conversationId: 'c' } });
    await setMeetBotTranscriptSource({ id: 'a', externalId: 'gcal-a', workspaceId: 'ws' }, 'room-1');
    expect((inWorkspace as jest.Mock).mock.calls[0][2]).toMatchObject({ userId: 'meet-bot', workspaceId: 'ws' });
    expect((db.call.updateMany as jest.Mock).mock.calls[0][0]).toEqual({
      where: { id: 'a', workspaceId: 'ws' },
      data: { metadata: { attendees: [], conversationId: 'c', meetBotTranscriptFrom: 'room-1' } },
    });
  });
});
