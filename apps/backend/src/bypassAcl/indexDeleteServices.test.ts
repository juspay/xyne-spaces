const find = {
  ticket: jest.fn(),
  message: jest.fn(),
  canvas: jest.fn(),
  call: jest.fn(),
  rca: jest.fn(),
  collectionItem: jest.fn(),
  messageAttachment: jest.fn(),
};
const asSystem = jest.fn((_tables: unknown, _reason: unknown, fn: () => unknown) => fn());

jest.mock('./base', () => ({ asSystem }));
jest.mock('@/database/client', () => ({
  db: {
    ticket: { findUnique: find.ticket },
    message: { findFirst: find.message },
    canvas: { findUnique: find.canvas },
    call: { findUnique: find.call },
    rCA: { findUnique: find.rca },
    collectionItem: { findFirst: find.collectionItem },
    messageAttachment: { findFirst: find.messageAttachment },
  },
}));

import { SubApp } from '@/vespa/src/types';
import { indexDeleteSkipReason } from './indexDeleteServices';

beforeEach(() => {
  jest.clearAllMocks();
  for (const mock of Object.values(find)) mock.mockResolvedValue(null);
});

describe('index delete job', () => {
  it('runs when the row is gone', async () => {
    expect(await indexDeleteSkipReason({ schema: 'ticket', docId: 't-1', workspaceId: 'ws-1' })).toBeNull();
    expect(find.ticket).toHaveBeenCalledWith({ where: { id: 't-1' }, select: { workspaceId: true } });
  });

  it('runs when the row is still there in the job workspace', async () => {
    find.call.mockResolvedValue({ workspaceId: 'ws-1' });
    expect(
      await indexDeleteSkipReason({ schema: 'file', docId: 'call-1', app: SubApp.TRANSCRIPT, workspaceId: 'ws-1' }),
    ).toBeNull();
  });

  it('is skipped when the row is still there in another workspace', async () => {
    find.ticket.mockResolvedValue({ workspaceId: 'ws-2' });
    const reason = await indexDeleteSkipReason({ schema: 'ticket', docId: 't-1', workspaceId: 'ws-1' });
    expect(reason).toContain('ws-2');
  });

  it('is skipped when the row is still there and the job names no workspace', async () => {
    find.canvas.mockResolvedValue({ workspaceId: 'ws-2' });
    expect(await indexDeleteSkipReason({ schema: 'file', docId: 'c-1', app: SubApp.CANVAS })).not.toBeNull();
  });

  it('runs with no workspace when the row is gone', async () => {
    expect(await indexDeleteSkipReason({ schema: 'file', docId: 'c-1', app: SubApp.CANVAS })).toBeNull();
  });

  it('looks the row up outside the job workspace', async () => {
    await indexDeleteSkipReason({ schema: 'ticket', docId: 't-1', workspaceId: 'ws-1' });
    expect(asSystem).toHaveBeenCalledTimes(1);
    expect(asSystem.mock.calls[0][0]).toEqual(['Ticket']);
  });

  it('counts a soft-deleted message, attachment or collection file as gone', async () => {
    await indexDeleteSkipReason({ schema: 'chat_message', docId: 'm-1', workspaceId: 'ws-1' });
    expect(find.message.mock.calls[0][0].where).toEqual({ messageId: 'm-1', isDeleted: false });

    await indexDeleteSkipReason({ schema: 'file', docId: 'a-1', app: SubApp.CHAT_ATTACHMENT, workspaceId: 'ws-1' });
    expect(find.messageAttachment.mock.calls[0][0].where).toEqual({ id: 'a-1', isDeleted: false });

    await indexDeleteSkipReason({ schema: 'file', docId: 'f-1', app: SubApp.COLLECTIONS, workspaceId: 'ws-1' });
    expect(find.collectionItem.mock.calls[0][0].where).toEqual({ fileId: 'f-1', isLatest: true, deletedAt: null });
  });

  it('checks every file table when a file job names no sub-app', async () => {
    // A collection item id (what the collection delete mutators send) matches no row by fileId.
    expect(await indexDeleteSkipReason({ schema: 'file', docId: 'item-1', workspaceId: 'ws-1' })).toBeNull();
    for (const mock of [find.canvas, find.call, find.rca, find.collectionItem, find.messageAttachment]) {
      expect(mock).toHaveBeenCalledTimes(1);
    }

    find.messageAttachment.mockResolvedValue({ workspaceId: 'ws-2' });
    expect(await indexDeleteSkipReason({ schema: 'file', docId: 'a-1', workspaceId: 'ws-1' })).not.toBeNull();
  });

  it('runs without a lookup for a schema that has no table', async () => {
    expect(await indexDeleteSkipReason({ schema: 'memory', docId: 'mem-1', workspaceId: 'ws-1' })).toBeNull();
    expect(await indexDeleteSkipReason({ schema: 'sam_transcript', docId: 's-1' })).toBeNull();
    expect(asSystem).not.toHaveBeenCalled();
  });
});
