const mockInbox = {
  findMany: jest.fn(),
  findFirst: jest.fn(),
  updateMany: jest.fn(),
  deleteMany: jest.fn(),
};

jest.mock('@/database/client', () => ({ db: { brainInboxItem: mockInbox } }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() } }));

import { BUILD_BATCH_SIZE, MAX_ATTEMPTS, claimPending, finishItem, finishRun, removeFileFromInbox, retryGivenUp } from '../brainInbox';

const row = (id: string, status: string) => ({ id, status, ownerUserId: 'su-1', workspaceId: 'ws-1' });

describe('brain inbox', () => {
  beforeEach(() => {
    for (const fn of Object.values(mockInbox)) fn.mockReset();
    mockInbox.updateMany.mockResolvedValue({ count: 1 });
  });

  describe('claimPending', () => {
    it('claims pending items first, then failed, then orphaned building ones, never gave-up', async () => {
      mockInbox.findMany
        .mockResolvedValueOnce([row('p1', 'pending'), row('p2', 'pending')])
        .mockResolvedValueOnce([row('f1', 'failed')])
        .mockResolvedValueOnce([row('b1', 'building')]);

      const items = await claimPending('su-1', 'ws-1', 'run-1');

      expect(items.map((item) => item.id)).toEqual(['p1', 'p2', 'f1', 'b1']);
      const queries = mockInbox.findMany.mock.calls.map(([args]) => args);
      expect(queries.map((q) => q.where.status)).toEqual(['pending', 'failed', 'building']);
      expect(queries.map((q) => q.take)).toEqual([BUILD_BATCH_SIZE, BUILD_BATCH_SIZE - 2, BUILD_BATCH_SIZE - 3]);
      for (const q of queries) expect(q.orderBy).toEqual({ createdAt: 'asc' });
      expect(mockInbox.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['p1', 'p2', 'f1', 'b1'] } },
        data: { status: 'building', runId: 'run-1', attempts: { increment: 1 }, error: null },
      });
    });

    it('a full batch of new items leaves failed ones for later', async () => {
      mockInbox.findMany.mockResolvedValueOnce(Array.from({ length: BUILD_BATCH_SIZE }, (_, i) => row(`p${i}`, 'pending')));

      const items = await claimPending('su-1', 'ws-1', 'run-1');

      expect(items).toHaveLength(BUILD_BATCH_SIZE);
      expect(mockInbox.findMany).toHaveBeenCalledTimes(1);
    });

    it('claims nothing when nothing waits', async () => {
      mockInbox.findMany.mockResolvedValue([]);
      await expect(claimPending('su-1', 'ws-1', 'run-1')).resolves.toEqual([]);
      expect(mockInbox.updateMany).not.toHaveBeenCalled();
    });
  });

  it('Try again: only the items given up on wait again, with all their tries back', async () => {
    mockInbox.updateMany.mockResolvedValue({ count: 2 });
    await expect(retryGivenUp('su-1', 'ws-1')).resolves.toBe(2);
    expect(mockInbox.updateMany).toHaveBeenCalledWith({
      where: { ownerUserId: 'su-1', workspaceId: 'ws-1', status: 'gave-up' },
      data: { status: 'pending', attempts: 0, error: null },
    });
  });

  describe('finishItem', () => {
    const building = (attempts: number) => ({ id: 'i1', ownerUserId: 'su-1', workspaceId: 'ws-1', attempts });

    it(`a failure before try ${MAX_ATTEMPTS} goes back to the next build`, async () => {
      mockInbox.findFirst.mockResolvedValue(building(MAX_ATTEMPTS - 1));
      await expect(finishItem('su-1', 'run-1', 'i1', false, 'empty file')).resolves.toBe(true);
      expect(mockInbox.updateMany).toHaveBeenCalledWith({
        where: { id: 'i1', ownerUserId: 'su-1', runId: 'run-1', status: 'building' },
        data: { status: 'failed', error: 'empty file' },
      });
    });

    it(`a failure on try ${MAX_ATTEMPTS} gives up, keeping the error`, async () => {
      mockInbox.findFirst.mockResolvedValue(building(MAX_ATTEMPTS));
      await finishItem('su-1', 'run-1', 'i1', false, 'too long');
      expect(mockInbox.updateMany).toHaveBeenCalledWith({
        where: { id: 'i1', ownerUserId: 'su-1', runId: 'run-1', status: 'building' },
        data: { status: 'gave-up', error: 'too long' },
      });
    });

    it('a success is done, whatever the attempts', async () => {
      mockInbox.findFirst.mockResolvedValue(building(MAX_ATTEMPTS));
      await finishItem('su-1', 'run-1', 'i1', true);
      expect(mockInbox.updateMany.mock.calls[0][0].data).toEqual({ status: 'done', error: null });
    });

    it('is false when another build claimed the item in between', async () => {
      mockInbox.findFirst.mockResolvedValue(building(1));
      mockInbox.updateMany.mockResolvedValue({ count: 0 });
      await expect(finishItem('su-1', 'run-1', 'i1', false)).resolves.toBe(false);
    });
  });

  describe('finishRun', () => {
    it(`a failed batch gives up items on try ${MAX_ATTEMPTS} and sends the rest back`, async () => {
      mockInbox.findMany.mockResolvedValue([row('i1', 'building'), row('i2', 'building'), row('i3', 'building')]);

      await finishRun('su-1', 'run-1', { ok: false, error: 'out of time', doneIds: ['i1'] });

      const stillInThisRun = { ownerUserId: 'su-1', runId: 'run-1', status: 'building' };
      expect(mockInbox.updateMany).toHaveBeenCalledWith({ where: { id: { in: ['i1'] }, ...stillInThisRun }, data: { status: 'done' } });
      expect(mockInbox.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['i2', 'i3'] }, ...stillInThisRun, attempts: { gte: MAX_ATTEMPTS } },
        data: { status: 'gave-up', error: 'out of time' },
      });
      expect(mockInbox.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['i2', 'i3'] }, ...stillInThisRun, attempts: { lt: MAX_ATTEMPTS } },
        data: { status: 'failed', error: 'out of time' },
      });
    });
  });

  it('a run the person stopped gives its unfinished items their try back, even on the last one', async () => {
    mockInbox.findMany.mockResolvedValue([row('i1', 'building')]);

    await finishRun('su-1', 'run-1', { ok: false, error: 'stopped', stoppedByPerson: true });

    expect(mockInbox.updateMany).toHaveBeenCalledTimes(1);
    expect(mockInbox.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['i1'] }, ownerUserId: 'su-1', runId: 'run-1', status: 'building' },
      data: { status: 'failed', error: 'stopped', attempts: { decrement: 1 } },
    });
  });

  describe('removeFileFromInbox', () => {
    it('removes items given up on too', async () => {
      mockInbox.deleteMany.mockResolvedValue({ count: 0 });
      await removeFileFromInbox('su-1', ['src-1']);
      expect(mockInbox.deleteMany).toHaveBeenCalledWith({
        where: { ownerUserId: 'su-1', itemKey: { in: ['file:src-1'] }, status: { in: ['pending', 'failed', 'gave-up'] } },
      });
    });
  });
});
