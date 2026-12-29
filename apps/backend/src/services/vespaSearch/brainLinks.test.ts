jest.mock('@xyne/brain-core', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { createHash } = require('node:crypto') as typeof import('node:crypto');
  return {
    BRAIN_SOURCES_SCOPE: 'BRAIN_SOURCES',
    SOURCE_ID_RE: /^s_[0-9a-f]{12}$/,
    sourceIdOf: (fileId: string, version: number) => `s_${createHash('sha256').update(`${fileId}:${version}`).digest('hex').slice(0, 12)}`,
  };
});
jest.mock('@/database/client', () => ({
  db: {
    collection: { findMany: jest.fn() },
    collectionItem: { findMany: jest.fn() },
    brainPage: { findMany: jest.fn() },
  },
}));
jest.mock('@/services/brain/brainCollection', () => ({ findBrainRoot: jest.fn() }));
jest.mock('@/services/brain/brainPageIds', () => ({ askedPageId: (owner: string, id: string) => (id.startsWith('p_') ? id : `p_${owner}-${id}`) }));

import { createHash } from 'node:crypto';
import { db } from '@/database/client';
import { findBrainRoot } from '@/services/brain/brainCollection';
import { brainFileUrl, brainPageLinks, brainSourceLinks } from './brainLinks';

const sid = (fileId: string, version: number) => `s_${createHash('sha256').update(`${fileId}:${version}`).digest('hex').slice(0, 12)}`;
const mocked = db as unknown as {
  collection: { findMany: jest.Mock };
  collectionItem: { findMany: jest.Mock };
  brainPage: { findMany: jest.Mock };
};
const OWNER = { userId: 'U1', workspaceId: 'W1' };
const ROOT = { id: 'root', ownerId: 'U1', workspaceId: 'W1' };
const item = (id: string, fileId: string, versionNumber: number, isLatest: boolean, collectionId = 'calls', name = `${id}.md`) => ({
  id,
  fileId,
  versionNumber,
  isLatest,
  collectionId,
  name,
});

beforeEach(() => {
  jest.resetAllMocks();
  (findBrainRoot as jest.Mock).mockResolvedValue(ROOT);
});

describe('brainFileUrl', () => {
  it('builds the KB viewer path of a Brain file', () => {
    expect(brainFileUrl('W1', ROOT, 'calls', 'item1')).toBe('/W1/knowledge-base/_/U1/root/calls/item1');
    expect(brainFileUrl('W1', ROOT, 'root', 'item1', 2)).toBe('/W1/knowledge-base/_/U1/root/_/item1?version=2');
  });
});

describe('brainSourceLinks', () => {
  it('finds a cited version in the caller\'s source folders and opens the latest one', async () => {
    mocked.collection.findMany.mockResolvedValue([{ id: 'calls' }, { id: 'uploads' }]);
    mocked.collectionItem.findMany.mockResolvedValue([item('v1', 'f1', 1, false), item('v2', 'f1', 2, true), item('u1', 'f2', 1, true, 'uploads')]);

    const links = await brainSourceLinks(OWNER, [sid('f1', 1), sid('f2', 1), 's_000000000000', 'not-an-id']);
    expect(links.get(sid('f1', 1))).toEqual({
      collectionItemId: 'v1',
      collectionId: 'root',
      folderId: 'calls',
      fileId: 'f1',
      versionNumber: 1,
      isLatestVersion: false,
      fileName: 'v1.md',
      url: '/W1/knowledge-base/_/U1/root/calls/v2?version=1',
    });
    expect(links.get(sid('f2', 1))).toMatchObject({ collectionItemId: 'u1', isLatestVersion: true, url: '/W1/knowledge-base/_/U1/root/uploads/u1' });
    expect(links.size).toBe(2);
    // Only the caller's own Brain is read.
    expect(findBrainRoot).toHaveBeenCalledWith('U1', 'W1');
    expect(mocked.collectionItem.findMany.mock.calls[0][0].where).toMatchObject({ rootCollectionId: 'root', deletedAt: null, collectionId: { in: ['calls', 'uploads'] } });
  });

  it('resolves nothing without a Brain or a valid id', async () => {
    expect((await brainSourceLinks(OWNER, ['nope'])).size).toBe(0);
    expect(findBrainRoot).not.toHaveBeenCalled();
    (findBrainRoot as jest.Mock).mockResolvedValue(null);
    expect((await brainSourceLinks(OWNER, [sid('f1', 1)])).size).toBe(0);
  });
});

describe('brain page links', () => {
  it('maps the caller\'s pages by docId or slug to their latest file', async () => {
    mocked.brainPage.findMany.mockResolvedValue([{ pageId: 'p_U1-zero-sync', fileId: 'pf1' }]);
    mocked.collectionItem.findMany.mockResolvedValue([item('pi1', 'pf1', 3, true, 'thing', 'p_U1-zero-sync.md')]);

    const byDocId = await brainPageLinks(OWNER, ['p_U1-zero-sync', 'p_other']);
    expect(byDocId.get('p_U1-zero-sync')).toMatchObject({ collectionItemId: 'pi1', versionNumber: 3, url: '/W1/knowledge-base/_/U1/root/thing/pi1' });
    expect(mocked.brainPage.findMany.mock.calls[0][0].where).toEqual({ ownerUserId: 'U1', workspaceId: 'W1', pageId: { in: ['p_U1-zero-sync', 'p_other'] } });

    const bySlug = await brainPageLinks(OWNER, ['zero-sync']);
    expect(bySlug.get('zero-sync')?.collectionItemId).toBe('pi1');
    // A slug is looked up by its hash: the rows have no readable one.
    expect(mocked.brainPage.findMany.mock.calls[1][0].where).toEqual({ ownerUserId: 'U1', workspaceId: 'W1', pageId: { in: ['p_U1-zero-sync'] } });
  });
});
