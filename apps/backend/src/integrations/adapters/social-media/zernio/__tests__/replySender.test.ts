// jest maps only '@xyne/shared/*' to source; the package root is ESM-only in dist.
jest.mock('@xyne/shared', () => ({
  EmailType: { DEFAULT: 'DEFAULT', REPLY: 'REPLY' },
  FormFieldType: { STRING: 'STRING' },
}));
const sendMessage = jest.fn();
const replyToComment = jest.fn();
const replyToMention = jest.fn();
const getLastInboundAt = jest.fn();

jest.mock('@/services/encryptionService', () => ({ decrypt: (value: string) => value }));
jest.mock('../../shared/metaDmThread', () => ({
  META_REPLY_WINDOW_MS: 24 * 60 * 60 * 1000,
  getLastInboundAt: (...args: unknown[]) => getLastInboundAt(...args),
}));
jest.mock('../client', () => {
  const actual = jest.requireActual('../client');
  return {
    ...actual,
    zernioClient: {
      sendMessage: (...args: unknown[]) => sendMessage(...args),
      replyToComment: (...args: unknown[]) => replyToComment(...args),
      replyToMention: (...args: unknown[]) => replyToMention(...args),
    },
  };
});

import { InteractionReplyValidationError } from '@/integrations/core/baseInteractionReplySender';
import { ZernioApiError } from '../client';
import { ZernioReplySender } from '../replySender';
import { source } from '../__fixtures__/events';

const HOUR = 60 * 60 * 1000;
const creds = (platform: 'facebook' | 'instagram') =>
  JSON.stringify({ provider: 'zernio', accountId: `${platform}-acc`, profileId: 'p1', platform, platformUserId: 'x', username: 'pro.fitness' });

function context(platform: 'facebook' | 'instagram', externalThreadId: string, body = 'Thanks!') {
  return {
    source: source(platform, { credentials: creds(platform) }),
    externalThreadId,
    subject: 'Subject',
    body,
    userId: 'user-1',
    authorName: 'Agent',
  };
}

describe('ZernioReplySender', () => {
  const sender = new ZernioReplySender();

  beforeEach(() => {
    jest.resetAllMocks();
    sendMessage.mockResolvedValue({ messageId: 'm_out' });
    replyToComment.mockResolvedValue({ commentId: 'c_out' });
    replyToMention.mockResolvedValue({ id: 'r_out' });
  });

  it('replies to a DM inside 24h with a standard message to the participant id', async () => {
    getLastInboundAt.mockResolvedValue(new Date(Date.now() - HOUR));
    const reply = await sender.sendReply(context('instagram', '2657590961356429:1764633600000'));
    expect(sendMessage).toHaveBeenCalledWith({
      accountId: 'instagram-acc',
      conversationId: '2657590961356429',
      message: 'Thanks!',
      humanAgent: false,
    });
    expect(reply.externalId).toBe('src-instagram:m_out');
    expect(reply.author.name).toBe('@pro.fitness');
  });

  it('uses the Human Agent tag for a Facebook DM between 24h and 7 days', async () => {
    getLastInboundAt.mockResolvedValue(new Date(Date.now() - 30 * HOUR));
    await sender.sendReply(context('facebook', '29978816478376861:1764633600000'));
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ humanAgent: true }));
  });

  it('refuses an Instagram DM after 24h', async () => {
    getLastInboundAt.mockResolvedValue(new Date(Date.now() - 30 * HOUR));
    await expect(sender.sendReply(context('instagram', '1:2'))).rejects.toBeInstanceOf(InteractionReplyValidationError);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('replies publicly under a comment', async () => {
    const reply = await sender.sendReply(context('facebook', 'zcomment:PAGE_POST:POST_COMMENT'));
    expect(replyToComment).toHaveBeenCalledWith({
      accountId: 'facebook-acc',
      postId: 'PAGE_POST',
      commentId: 'POST_COMMENT',
      message: 'Thanks!',
    });
    expect(reply.externalId).toBe('src-facebook:comment-reply:c_out');
  });

  it('replies to an Instagram mention through the mention API', async () => {
    await sender.sendReply(context('instagram', 'zmention:MEDIA:COMMENT'));
    expect(replyToMention).toHaveBeenCalledWith({ accountId: 'instagram-acc', mediaId: 'MEDIA', commentId: 'COMMENT', message: 'Thanks!' });
  });

  it('explains when a mention cannot be answered from the desk', async () => {
    await expect(sender.sendReply(context('facebook', 'znoreply:1_2'))).rejects.toThrow('respond directly on Facebook');
  });

  it("passes Meta's refusal to the agent", async () => {
    replyToComment.mockRejectedValue(
      new ZernioApiError('Platform error: 100', 400, 'platform_api_error', '(#100) not a valid comment ID'),
    );
    await expect(sender.sendReply(context('instagram', 'zcomment:P:C'))).rejects.toThrow(
      'Instagram did not accept the reply ((#100) not a valid comment ID)',
    );
  });

  it('enforces the Instagram byte limit', async () => {
    await expect(sender.sendReply(context('instagram', 'zcomment:P:C', 'é'.repeat(600)))).rejects.toThrow('1000-byte limit');
  });

  it('asks to reconnect when credentials are not Zernio ones', async () => {
    const ctx = { ...context('facebook', 'zcomment:P:C'), source: source('facebook', { credentials: '{"pageAccessToken":"x"}' }) };
    await expect(sender.sendReply(ctx)).rejects.toThrow('please reconnect');
  });
});
