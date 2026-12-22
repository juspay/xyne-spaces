const mockPages = { updateMany: jest.fn(), findUnique: jest.fn(), create: jest.fn() };
jest.mock('@/database/client', () => ({ db: { brainPage: mockPages } }));

import { UnreadableString } from '@xyne/spec';
import { savePageRow } from '../brainPageRow';

const fields = { kind: 'track', date: '', partOf: '', affects: [], causedBy: [], supersedes: [], links: [], sourceIds: [], participants: [], state: '', owner: '', aliases: [], updatedAt: '2026-12-22' };
const save = (fileVersion: number) =>
  savePageRow({ ownerId: 'u1', workspaceId: 'w1', fileId: 'f1', fileVersion, slug: 'pay', type: 'thing', fields, title: UnreadableString.make('t'), oneLiner: null });

describe('savePageRow', () => {
  beforeEach(() => {
    for (const fn of Object.values(mockPages)) fn.mockReset();
  });

  it('replaces only a row of the same or an older version of the file, or of another file', async () => {
    mockPages.updateMany.mockResolvedValue({ count: 1 });
    await save(2);
    expect(mockPages.updateMany.mock.calls[0][0].where).toEqual({
      ownerUserId: 'u1', slug: 'pay', OR: [{ fileId: { not: 'f1' } }, { fileVersion: { lte: 2 } }],
    });
    expect(mockPages.create).not.toHaveBeenCalled();
  });

  it('leaves a newer row alone', async () => {
    mockPages.updateMany.mockResolvedValue({ count: 0 });
    mockPages.findUnique.mockResolvedValue({ id: 'r1' });
    await save(1);
    expect(mockPages.create).not.toHaveBeenCalled();
  });

  it('creates a missing row, and settles with another writer that created it first', async () => {
    mockPages.updateMany.mockResolvedValue({ count: 0 });
    mockPages.findUnique.mockResolvedValue(null);
    mockPages.create.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }));
    await save(1);
    expect(mockPages.create.mock.calls[0][0].data).toMatchObject({ ownerUserId: 'u1', slug: 'pay', fileVersion: 1 });
    expect(mockPages.updateMany).toHaveBeenCalledTimes(2);
  });
});
