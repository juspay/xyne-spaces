const listConversations = jest.fn();
const listMessages = jest.fn();
const listCommentedPosts = jest.fn();
const listPostComments = jest.fn();
const listMentions = jest.fn();
const redisStore = new Map<string, string>();

jest.mock('@/services/redisService', () => ({
  redisService: {
    get: async (key: string) => redisStore.get(key) ?? null,
    set: async (key: string, value: string) => {
      redisStore.set(key, value);
      return true;
    },
  },
}));
jest.mock('../client', () => {
  const actual = jest.requireActual('../client');
  return {
    ...actual,
    zernioClient: {
      listConversations: (...args: unknown[]) => listConversations(...args),
      listMessages: (...args: unknown[]) => listMessages(...args),
      listCommentedPosts: (...args: unknown[]) => listCommentedPosts(...args),
      listPostComments: (...args: unknown[]) => listPostComments(...args),
      listMentions: (...args: unknown[]) => listMentions(...args),
    },
  };
});

import { ZernioApiError } from '../client';
import { pollZernioAccount } from '../poller';
import { zernioPollWindow } from '../flow';
import type { ZernioCredentials } from '../types';
import { source } from '../__fixtures__/events';

const credentials: ZernioCredentials = {
  provider: 'zernio',
  accountId: 'igaccount',
  profileId: 'p1',
  platform: 'instagram',
  platformUserId: '17841452429111703',
};
const window = { start: new Date('2026-12-04T10:00:00Z'), end: new Date('2026-12-04T11:00:00Z') };

describe('pollZernioAccount', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    redisStore.clear();
    listConversations.mockResolvedValue({ data: [], nextCursor: null });
    listCommentedPosts.mockResolvedValue([]);
    listMentions.mockResolvedValue({ data: [], nextCursor: null });
  });

  it('turns incoming messages in the window into message.received events with Meta ids', async () => {
    listConversations.mockResolvedValue({
      data: [{ id: '2657590961356429', participantId: '2657590961356429', participantName: 'Two', participantUsername: 'customer.two' }],
      nextCursor: null,
    });
    listMessages.mockResolvedValue({
      messages: [
        { id: 'mid_new', senderId: '2657590961356429', direction: 'incoming', message: 'hi', createdAt: '2026-12-04T10:30:00Z' },
        { id: 'mid_reply', senderId: 'page', direction: 'outgoing', message: 'ok', createdAt: '2026-12-04T10:20:00Z' },
        { id: 'mid_old', senderId: '2657590961356429', direction: 'incoming', message: 'old', createdAt: '2026-12-04T09:00:00Z' },
      ],
      nextCursor: 'more',
    });

    const { events, complete } = await pollZernioAccount(credentials, 'src', window);

    expect(complete).toBe(true);
    // Stops paging once it reaches messages older than the window.
    expect(listMessages).toHaveBeenCalledTimes(1);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event: 'message.received',
      account: { id: 'igaccount', platform: 'instagram' },
      message: {
        platformMessageId: 'mid_new',
        direction: 'incoming',
        text: 'hi',
        sender: { id: '2657590961356429', name: 'Two', username: 'customer.two' },
        sentAt: '2026-12-04T10:30:00Z',
      },
    });
    expect(listConversations).toHaveBeenCalledWith({ accountId: 'igaccount', updatedSince: '2026-12-04T10:00:00.000Z', cursor: undefined });
  });

  it('reads comments only for posts whose count moved, and keeps re-reading them for a while', async () => {
    listCommentedPosts.mockResolvedValue([{ id: 'post1', commentCount: 2 }]);
    listPostComments.mockResolvedValue({
      comments: [
        {
          id: 'c1',
          message: 'top',
          createdTime: '2026-12-04T10:10:00Z',
          from: { id: 'u1', username: 'one' },
          replies: [{ id: 'c2', message: 'reply', createdTime: '2026-12-04T10:15:00Z', from: { id: 'u2', username: 'two' } }],
        },
      ],
      nextCursor: null,
    });

    const first = await pollZernioAccount(credentials, 'src', window);
    expect(first.events.map((e) => e.comment?.id)).toEqual(['c1', 'c2']);
    expect(first.events[1].comment).toMatchObject({ isReply: true, parentCommentId: 'c1', platformPostId: 'post1' });

    // Same count, still inside the re-check period: read again (Zernio's list may lag).
    await pollZernioAccount(credentials, 'src', window);
    expect(listPostComments).toHaveBeenCalledTimes(2);

    // Re-check period over and count unchanged: skipped.
    const key = 'zernio:poll:post:src:post1';
    redisStore.set(key, JSON.stringify({ count: 2, recheckUntil: Date.now() - 1 }));
    await pollZernioAccount(credentials, 'src', window);
    expect(listPostComments).toHaveBeenCalledTimes(2);

    // A Fetch from the desk reads every post.
    await pollZernioAccount(credentials, 'src', window, { allPosts: true });
    expect(listPostComments).toHaveBeenCalledTimes(3);
  });

  it('returns mentions inside the window', async () => {
    listMentions.mockResolvedValue({
      data: [
        { id: 'm1', platform: 'instagram', type: 'comment', mediaId: 'media', commentId: 'c9', content: '@us', publishedAt: '2026-12-04T10:40:00Z' },
        { id: 'm0', platform: 'instagram', type: 'comment', mediaId: 'media', commentId: 'c8', content: 'old', publishedAt: '2026-12-03T10:40:00Z' },
      ],
      nextCursor: 'next',
    });
    const { events } = await pollZernioAccount(credentials, 'src', window);
    expect(listMentions).toHaveBeenCalledTimes(1);
    expect(events).toEqual([
      expect.objectContaining({ event: 'mention.received', mention: expect.objectContaining({ id: 'm1', mediaId: 'media', commentId: 'c9' }) }),
    ]);
  });

  it('keeps what it read and reports incomplete when rate-limited', async () => {
    listConversations.mockResolvedValue({ data: [], nextCursor: null });
    listCommentedPosts.mockRejectedValue(new ZernioApiError('Too many requests', 429, undefined, undefined));
    const { complete } = await pollZernioAccount(credentials, 'src', window);
    expect(complete).toBe(false);
    expect(listMentions).not.toHaveBeenCalled();
  });

  it('still reads the other kinds when one fails', async () => {
    listCommentedPosts.mockRejectedValue(new ZernioApiError('boom', 500, undefined, undefined));
    const { complete } = await pollZernioAccount(credentials, 'src', window);
    expect(complete).toBe(false);
    expect(listMentions).toHaveBeenCalled();
  });
});

describe('zernioPollWindow', () => {
  const now = new Date('2026-12-04T12:00:00Z');

  it('resumes a little before the last poll', () => {
    const src = source('instagram', { lastSyncCursor: '2026-12-04T11:58:00.000Z' });
    expect(zernioPollWindow(src, undefined, now)).toEqual({ start: new Date('2026-12-04T11:53:00Z'), end: now });
  });

  it('reaches back a day on the first poll, never before the account was connected', () => {
    const src = source('instagram', { lastSyncCursor: null, createdAt: new Date('2026-12-04T08:00:00Z') });
    expect(zernioPollWindow(src, undefined, now).start).toEqual(new Date('2026-12-04T08:00:00Z'));
  });

  it('uses the range a person picked, or the last week for a plain Fetch', () => {
    const src = source('instagram');
    const backfill = { startDate: new Date('2026-11-01T00:00:00Z'), endDate: new Date('2026-11-02T00:00:00Z') };
    expect(zernioPollWindow(src, { backfill }, now)).toEqual({ start: backfill.startDate, end: backfill.endDate });
    expect(zernioPollWindow(src, { ignoreSyncCursor: true }, now).start).toEqual(new Date('2026-11-27T12:00:00Z'));
  });
});
