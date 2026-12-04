import type { ExternalSource } from '@prisma/client';
import type { ZernioWebhookEvent } from '../types';

// Shapes copied from real Zernio deliveries (ids kept, text and names replaced).

export const FB_PAGE_ID = '1476902425509653';
export const IG_USER_ID = '17841452429111703';

export function source(sourceType: 'facebook' | 'instagram', overrides: Partial<ExternalSource> = {}): ExternalSource {
  return {
    id: `src-${sourceType}`,
    name: sourceType === 'facebook' ? 'zernio-fbaccount' : 'zernio-igaccount',
    sourceType,
    displayName: sourceType === 'facebook' ? 'Professional Fitness' : 'pro.fitness',
    externalIdentifier: sourceType === 'facebook' ? FB_PAGE_ID : IG_USER_ID,
    channelId: 'channel-1',
    workspaceId: 'ws-1',
    credentials: 'encrypted',
    isActive: true,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    ...overrides,
  } as ExternalSource;
}

export const fbMessage: ZernioWebhookEvent = {
  id: 'c74bfa84-2586-4ea5-8af8-a76c90047050',
  event: 'message.received',
  message: {
    id: '6b10001fc8225daa989e68d8',
    conversationId: '6b10001fc8225daa989e68d7',
    platform: 'facebook',
    platformMessageId: 'm_fbmid',
    direction: 'incoming',
    text: 'Hello from Messenger',
    attachments: [],
    sender: { id: '29978816478376861', name: 'Customer One' },
    sentAt: '2026-12-02T11:25:17.212Z',
  },
  account: { id: 'fbaccount', platform: 'facebook', pageId: FB_PAGE_ID },
};

export const igMessage: ZernioWebhookEvent = {
  id: '2c8fa37c-4ae5-4a39-8f89-0e5082ace87c',
  event: 'message.received',
  message: {
    id: '6b0fffeb4a5f5506156b7cf7',
    conversationId: '6b0ee5adbd301ee7585db040',
    platform: 'instagram',
    platformMessageId: 'aWdfmid',
    direction: 'incoming',
    text: 'Hi there',
    attachments: [
      { type: 'image', url: 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1' },
      { type: 'ephemeral', url: null },
    ],
    sender: { id: '2657590961356429', name: 'Customer Two', username: 'customer.two' },
    sentAt: '2026-12-02T11:24:25.859Z',
  },
  account: { id: 'igaccount', platform: 'instagram' },
};

export const fbComment: ZernioWebhookEvent = {
  id: '64abec51-1236-43a8-b98a-20472cabb474',
  event: 'comment.received',
  comment: {
    id: '122101227897566478_2372517653548407',
    postId: '',
    platformPostId: `${FB_PAGE_ID}_122101227897566478`,
    platform: 'facebook',
    text: 'Is this available?',
    author: { id: '29978816478376861', name: 'Customer One', isOwnAccount: false },
    createdAt: '2026-12-02T11:10:11.000Z',
    isReply: false,
    parentCommentId: null,
  },
  account: { id: 'fbaccount', platform: 'facebook' },
};

export const igReplyComment: ZernioWebhookEvent = {
  id: 'd1bace8a-36dc-43f8-9c73-0ca8d99e75b1',
  event: 'comment.received',
  comment: {
    id: '18160002355544913',
    postId: null,
    platformPostId: '18131221570881376',
    platform: 'instagram',
    text: 'Following up',
    author: { id: '2657590961356429', username: 'customer.two', isOwnAccount: false },
    createdAt: '2026-12-02T09:16:38.833Z',
    isReply: true,
    parentCommentId: '18119288405587475',
  },
  account: { id: 'igaccount', platform: 'instagram' },
};

export const igMention: ZernioWebhookEvent = {
  id: 'mention_6b100660526e8b118018fce8',
  event: 'mention.received',
  mention: {
    id: '6b100660526e8b118018fce8',
    platform: 'instagram',
    type: 'comment',
    mediaId: '18137174923743914',
    postId: null,
    commentId: '18241307080322674',
    content: '@pro.fitness help',
    permalink: null,
    authorName: null,
    authorUsername: null,
    publishedAt: '2026-12-02T11:52:00.206Z',
  },
  account: { id: 'igaccount', platform: 'instagram' },
};
