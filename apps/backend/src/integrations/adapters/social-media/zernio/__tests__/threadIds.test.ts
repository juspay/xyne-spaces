import { decodeZernioThread, encodeZernioThread } from '../threadIds';

describe('Zernio thread ids', () => {
  it('round-trips each reply target', () => {
    for (const target of [
      { kind: 'comment' as const, postId: '1476902425509653_122101227897566478', commentId: '122101227897566478_2372517653548407' },
      { kind: 'mention' as const, mediaId: '18137174923743914', commentId: '18241307080322674' },
      { kind: 'none' as const, key: '1_2' },
    ]) {
      expect(decodeZernioThread(encodeZernioThread(target))).toEqual(target);
    }
  });

  it('treats a DM thread as not a Zernio comment thread', () => {
    expect(decodeZernioThread('2657590961356429:1764633600000')).toBeNull();
  });
});
