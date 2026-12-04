// jest maps only '@xyne/shared/*' to source; the package root is ESM-only in dist.
jest.mock('@xyne/shared', () => ({
  EmailType: { DEFAULT: 'DEFAULT', REPLY: 'REPLY' },
  FormFieldType: { STRING: 'STRING' },
}));
const findManyStored = jest.fn();
const findLatestForIgsid = jest.fn();

jest.mock('@/database/client', () => ({
  db: { externalMessage: { findMany: (...args: unknown[]) => findManyStored(...args) } },
}));
jest.mock('@/database/repositories/externalMessageRepository', () => ({
  ExternalMessageRepository: jest.fn().mockImplementation(() => ({
    findLatestForIgsid: (...args: unknown[]) => findLatestForIgsid(...args),
    findByExternalId: jest.fn(),
  })),
}));
jest.mock('../../facebook/historyFetcher', () => ({ paceHistoryWrite: jest.fn() }));

import type { NormalizedData } from '@/integrations/core/types';
import { ZernioFlow } from '../flow';
import { ZernioTransformer } from '../transformer';
import { fbComment, fbMessage, igMention, igMessage, source } from '../__fixtures__/events';

describe('ZernioTransformer', () => {
  const flow = new ZernioFlow();
  const transformer = new ZernioTransformer();

  beforeEach(() => {
    findManyStored.mockResolvedValue([]);
    findLatestForIgsid.mockResolvedValue(null);
  });

  async function run(event: unknown, type: 'facebook' | 'instagram'): Promise<NormalizedData[]> {
    const src = source(type);
    const [item] = await flow.preprocess(event, src);
    const result = await transformer.transform(item, src);
    expect(result.success).toBe(true);
    return result.data ?? [];
  }

  it('keeps the Meta DM thread and externalId shape', async () => {
    const [dm] = await run(fbMessage, 'facebook');
    const windowStart = Math.floor(Date.parse('2026-12-02T11:25:17.212Z') / 86_400_000) * 86_400_000;
    expect(dm.externalId).toBe('src-facebook:m_fbmid');
    expect(dm.externalThreadId).toBe(`29978816478376861:${windowStart}`);
    expect(dm.emailData?.subject).toBe('Facebook message from Customer One');
  });

  it('stores only the downloadable Instagram attachment', async () => {
    const [dm] = await run(igMessage, 'instagram');
    expect(dm.attachments).toHaveLength(1);
    expect(dm.author).toEqual({ name: 'customer.two', externalId: '2657590961356429' });
  });

  it('puts the reply target on a comment thread', async () => {
    const [comment] = await run(fbComment, 'facebook');
    expect(comment.externalThreadId).toBe(
      'zcomment:1476902425509653_122101227897566478:122101227897566478_2372517653548407',
    );
    expect(comment.externalId).toBe('src-facebook:comment:122101227897566478_2372517653548407');
  });

  it('puts the reply target on an Instagram mention thread', async () => {
    const [mention] = await run(igMention, 'instagram');
    expect(mention.externalThreadId).toBe('zmention:18137174923743914:18241307080322674');
    expect(mention.emailData?.subject).toBe('Instagram mention by @Instagram user');
  });

  it('drops a redelivered event that is already stored', async () => {
    findManyStored.mockResolvedValue([{ externalId: 'src-facebook:m_fbmid' }]);
    expect(await run(fbMessage, 'facebook')).toEqual([]);
  });
});
