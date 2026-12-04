import { ZernioFlow } from '../flow';
import { fbComment, fbMessage, igMention, igMessage, igReplyComment, IG_USER_ID, source } from '../__fixtures__/events';

describe('ZernioFlow', () => {
  const flow = new ZernioFlow();

  it('routes a delivery to the source named after its Zernio account', () => {
    expect(flow.getSourceNameFromDB(fbMessage)).toBe('zernio-fbaccount');
    expect(flow.getSourceNameFromDB({ event: 'webhook.test' })).toBeUndefined();
  });

  it('does nothing for a manual fetch (webhooks only)', async () => {
    expect(await flow.preprocess(undefined, source('facebook'))).toEqual([]);
  });

  it('maps a Messenger DM onto the Facebook adapter shape', async () => {
    const [item] = await flow.preprocess(fbMessage, source('facebook'));
    expect(item).toEqual({
      recipient: { id: '1476902425509653' },
      timestamp: Date.parse('2026-12-02T11:25:17.212Z'),
      sender: { id: '29978816478376861', name: 'Customer One' },
      message: { mid: 'm_fbmid', text: 'Hello from Messenger' },
    });
  });

  it('maps an Instagram DM with the username and keeps url-less attachments', async () => {
    const [item] = await flow.preprocess(igMessage, source('instagram'));
    expect(item).toMatchObject({
      sender: { id: '2657590961356429', username: 'customer.two' },
      message: {
        mid: 'aWdfmid',
        text: 'Hi there',
        attachments: [
          { type: 'image', payload: { url: 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1' } },
          { type: 'ephemeral', payload: { url: '' } },
        ],
      },
    });
  });

  it('marks an edit as a content update', async () => {
    const [item] = await flow.preprocess({ ...igMessage, event: 'message.edited' }, source('instagram'));
    expect(item).toMatchObject({ isContentUpdate: true, message: { mid: 'aWdfmid' } });
  });

  it('skips outgoing messages and the account messaging itself', async () => {
    const outgoing = { ...igMessage, message: { ...igMessage.message!, direction: 'outgoing' as const } };
    const self = { ...igMessage, message: { ...igMessage.message!, sender: { id: IG_USER_ID } } };
    expect(await flow.preprocess(outgoing, source('instagram'))).toEqual([]);
    expect(await flow.preprocess(self, source('instagram'))).toEqual([]);
  });

  it('maps a Facebook comment with a public-reply target', async () => {
    const [item] = await flow.preprocess(fbComment, source('facebook'));
    expect(item).toMatchObject({
      type: 'comment',
      senderName: 'Customer One',
      commentId: '122101227897566478_2372517653548407',
      rawCommentId: '122101227897566478_2372517653548407',
      postId: '1476902425509653_122101227897566478',
      zernioReplyTarget: {
        kind: 'comment',
        postId: '1476902425509653_122101227897566478',
        commentId: '122101227897566478_2372517653548407',
      },
    });
  });

  it('threads a reply comment under its parent', async () => {
    const [item] = await flow.preprocess(igReplyComment, source('instagram'));
    expect(item).toMatchObject({
      type: 'comment',
      senderUsername: 'customer.two',
      commentId: '18119288405587475',
      rawCommentId: '18160002355544913',
      mediaId: '18131221570881376',
      zernioReplyTarget: { kind: 'comment', postId: '18131221570881376', commentId: '18119288405587475' },
    });
  });

  it("skips the account's own comments (the desk's replies coming back)", async () => {
    const own = { ...fbComment, comment: { ...fbComment.comment!, author: { id: '1', isOwnAccount: true } } };
    expect(await flow.preprocess(own, source('facebook'))).toEqual([]);
  });

  it('maps an Instagram mention in a comment to a mention-reply target', async () => {
    const [item] = await flow.preprocess(igMention, source('instagram'));
    expect(item).toMatchObject({
      type: 'mention',
      senderUsername: 'Instagram user',
      text: '@pro.fitness help',
      commentId: '18241307080322674',
      mediaId: '18137174923743914',
      zernioReplyTarget: { kind: 'mention', mediaId: '18137174923743914', commentId: '18241307080322674' },
    });
  });

  it('marks a Facebook mention as not repliable', async () => {
    const fbMention = {
      ...igMention,
      mention: { ...igMention.mention!, platform: 'facebook', mediaId: null, postId: '1_2', commentId: null },
    };
    const [item] = await flow.preprocess(fbMention, source('facebook'));
    expect(item).toMatchObject({ type: 'mention', zernioReplyTarget: { kind: 'none', key: '1_2' } });
  });

  it('ignores events a ticket does not need', async () => {
    expect(await flow.preprocess({ ...fbMessage, event: 'message.read' }, source('facebook'))).toEqual([]);
  });
});
