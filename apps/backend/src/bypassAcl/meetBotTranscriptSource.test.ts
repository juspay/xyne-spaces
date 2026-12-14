jest.mock('@xyne/shared', () => ({ CallOrigin: { MEET_BOT: 'MEET_BOT' } }));
jest.mock('./base', () => ({
  asSystem: jest.fn((_t: unknown, _r: unknown, fn: () => unknown) => fn()),
  inWorkspace: jest.fn((_t: unknown, _r: unknown, _s: unknown, fn: () => unknown) => fn()),
}));
jest.mock('@/database/tenant/context', () => ({ currentWorkspaceScope: jest.fn(() => null) }));
jest.mock('@/database/client', () => ({
  db: { call: { findUnique: jest.fn(), findFirst: jest.fn(), updateMany: jest.fn() } },
}));

import { db } from '@/database/client';
import { asSystem, inWorkspace } from './base';
import { sealedTranscriptSourceId, setMeetBotTranscriptSource } from './meetBotTranscriptSource';

const findUnique = db.call.findUnique as jest.Mock;
const findFirst = db.call.findFirst as jest.Mock;

beforeEach(() => jest.clearAllMocks());

describe("a Meet attendee's sealed transcript", () => {
  it("reads the carrier's when the carrier lists the call as delivered to", async () => {
    findUnique.mockResolvedValue({ workspaceId: 'ws' });
    findFirst
      .mockResolvedValueOnce({ metadata: { meetBotTranscriptFrom: 'room-1' } })
      .mockResolvedValueOnce({ metadata: { meetBot: { deliveredTo: ['gcal-a'] } } });

    await expect(sealedTranscriptSourceId('gcal-a')).resolves.toBe('room-1');
    // The system read takes the workspace only; the rest runs in that workspace.
    expect(findUnique).toHaveBeenCalledWith({ where: { externalId: 'gcal-a' }, select: { workspaceId: true } });
    expect((inWorkspace as jest.Mock).mock.calls[0][2]).toMatchObject({ userId: 'meet-bot', workspaceId: 'ws' });
    // Only a bot carrier in the same workspace.
    expect(findFirst).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { externalId: 'room-1', workspaceId: 'ws', callOrigin: 'MEET_BOT' } }),
    );
  });

  it("ignores a pointer the carrier doesn't back", async () => {
    findUnique.mockResolvedValue({ workspaceId: 'ws' });
    findFirst
      .mockResolvedValueOnce({ metadata: { meetBotTranscriptFrom: 'room-1' } })
      .mockResolvedValueOnce({ metadata: { meetBot: { deliveredTo: ['someone-else'] } } });
    await expect(sealedTranscriptSourceId('gcal-a')).resolves.toBe('gcal-a');

    findFirst.mockResolvedValueOnce({ metadata: { meetBotTranscriptFrom: 'room-1' } }).mockResolvedValueOnce(null);
    await expect(sealedTranscriptSourceId('gcal-a')).resolves.toBe('gcal-a');
  });

  it('is the call itself without a pointer, or without a call', async () => {
    findUnique.mockResolvedValue({ workspaceId: 'ws' });
    findFirst.mockResolvedValueOnce({ metadata: {} });
    await expect(sealedTranscriptSourceId('call-1')).resolves.toBe('call-1');
    expect(findFirst).toHaveBeenCalledTimes(1);

    findUnique.mockResolvedValue(null);
    await expect(sealedTranscriptSourceId('call-2')).resolves.toBe('call-2');
    expect(inWorkspace).toHaveBeenCalledTimes(1);
  });

  it("points a call at the carrier in the call's workspace, keeping its metadata", async () => {
    findFirst.mockResolvedValue({ metadata: { attendees: [], conversationId: 'c' } });
    await setMeetBotTranscriptSource({ id: 'a', externalId: 'gcal-a', workspaceId: 'ws' }, 'room-1');
    expect(asSystem).not.toHaveBeenCalled();
    expect((inWorkspace as jest.Mock).mock.calls[0][2]).toMatchObject({ userId: 'meet-bot', workspaceId: 'ws' });
    expect((db.call.updateMany as jest.Mock).mock.calls[0][0]).toEqual({
      where: { id: 'a', workspaceId: 'ws' },
      data: { metadata: { attendees: [], conversationId: 'c', meetBotTranscriptFrom: 'room-1' } },
    });
  });
});
