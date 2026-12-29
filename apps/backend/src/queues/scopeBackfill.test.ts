const SEED = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
const mockConfig = { enc: { enableDbEncryption: true }, internal: { tokenSigningKey: SEED, tokenVerifyKey: '' }, vespa: {} };

jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/database/tenant/context', () => ({ currentWorkspaceId: () => null, getContextOrNull: () => null, currentRequest: () => null }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/services/scopeParent', () => ({ ...jest.requireActual('@/services/scopeParent'), workspaceOfParent: jest.fn() }));
jest.mock('@/services/deriveScopeToken', () => ({ deriveScopeToken: jest.fn() }));
jest.mock('bull', () => {
  class FakeBull {
    constructor(public name: string) {}
  }
  Object.assign(FakeBull.prototype, { add: jest.fn(), addBulk: jest.fn(), process: jest.fn() });
  return { __esModule: true, default: FakeBull };
});

import { backfillJobScopes, type BackfillJob, type BackfillQueue } from './scopeBackfill';
import { JOB_PARENT_FIELD, JOB_SCOPE_FIELD } from './jobScopeHooks';
import { defineTokenQueue } from './registry';
import { workspaceOfParent } from '@/services/scopeParent';
import { verifyScopeToken } from '@/services/encryption/scopeToken';

type FakeJob = BackfillJob & { update: jest.Mock };
const job = (id: number, data: unknown): FakeJob => {
  const j: FakeJob = { id, data, update: jest.fn(async (next: unknown) => void (j.data = next)) };
  return j;
};

/** A queue holding `byState` jobs; getJobs pages through them as Bull does (inclusive end). */
function fakeQueue(byState: Partial<Record<string, Array<FakeJob | null>>>) {
  const queue = {
    getJobs: jest.fn(async ([state]: string[], start = 0, end = -1) => (byState[state] ?? []).slice(start, end + 1)),
    close: jest.fn(async () => undefined),
  };
  return queue as typeof queue & BackfillQueue;
}

const notify = defineTokenQueue<Record<string, unknown>>('notify', (d) => {
  if (typeof d.conversationId !== 'string') throw new Error('needs conversationId');
  return { kind: 'conversation', id: d.conversationId };
});
const removed = defineTokenQueue<Record<string, unknown>>('removed', (d) => ({ kind: 'message', id: String(d.messageId), gone: true }));

beforeEach(() => {
  jest.clearAllMocks();
  mockConfig.internal.tokenSigningKey = SEED;
  jest.mocked(workspaceOfParent).mockImplementation(async (p) => (p.id === 'gone' ? null : 'ws1'));
});

describe('backfillJobScopes', () => {
  it('gives waiting, delayed and paused jobs without a token the one they would be queued with', async () => {
    const waiting = job(1, { conversationId: 'c1' });
    const delayed = job(2, { conversationId: 'c2', [JOB_PARENT_FIELD]: 'conversation:stale' });
    const paused = job(3, { conversationId: 'c3' });
    const queue = fakeQueue({ waiting: [waiting, null], delayed: [delayed], paused: [paused] });
    const [counts] = await backfillJobScopes({ queues: [notify], openQueue: async () => queue });

    expect(counts).toEqual({ queue: 'notify', updated: 3, alreadyScoped: 0, skipped: 0, failed: 0 });
    expect(queue.getJobs.mock.calls.map(([states]) => states[0])).toEqual(['waiting', 'delayed', 'paused']);
    const data = delayed.data as Record<string, unknown>;
    expect(data[JOB_PARENT_FIELD]).toBe('conversation:c2');
    expect(verifyScopeToken(data[JOB_SCOPE_FIELD] as string)).toEqual({ wid: 'ws1', sub: 'job:notify', parent: 'conversation:c2' });
    expect(data.conversationId).toBe('c2');
    expect(queue.close).toHaveBeenCalled();
  });

  it('leaves a job for a row already deleted without a token: there is no workspace it is queued from', async () => {
    const deleted = job(1, { messageId: 'm1', workspaceId: 'ws1' });
    const [counts] = await backfillJobScopes({ queues: [removed], openQueue: async () => fakeQueue({ delayed: [deleted] }) });
    expect(counts).toMatchObject({ updated: 0, skipped: 1 });
    expect(deleted.update).not.toHaveBeenCalled();
    expect(workspaceOfParent).not.toHaveBeenCalled();
  });

  it('leaves jobs that have a token, name no parent, or whose parent is in no workspace', async () => {
    const scoped = job(1, { conversationId: 'c1', [JOB_SCOPE_FIELD]: 'tok', [JOB_PARENT_FIELD]: 'conversation:c1' });
    const noParent = job(2, { other: 1 });
    const gone = job(3, { conversationId: 'gone' });
    const notObject = job(4, 'text');
    const [counts] = await backfillJobScopes({ queues: [notify], openQueue: async () => fakeQueue({ waiting: [scoped, noParent, gone, notObject] }) });
    expect(counts).toMatchObject({ updated: 0, alreadyScoped: 1, skipped: 3, failed: 0 });
    for (const j of [scoped, noParent, gone, notObject]) expect(j.update).not.toHaveBeenCalled();
  });

  it('pages through a long queue', async () => {
    const many = Array.from({ length: 1201 }, (_, i) => job(i, { conversationId: `c${i}` }));
    const queue = fakeQueue({ waiting: many });
    const [counts] = await backfillJobScopes({ queues: [notify], openQueue: async () => queue });
    expect(counts.updated).toBe(1201);
    expect(queue.getJobs.mock.calls.filter(([states]) => states[0] === 'waiting')).toHaveLength(3);
  });

  it('is idempotent', async () => {
    const queue = fakeQueue({ waiting: [job(1, { conversationId: 'c1' })] });
    await backfillJobScopes({ queues: [notify], openQueue: async () => queue });
    const [again] = await backfillJobScopes({ queues: [notify], openQueue: async () => queue });
    expect(again).toMatchObject({ updated: 0, alreadyScoped: 1 });
  });

  it('never throws: a failing update or an unreadable queue is counted, and the other queues go on', async () => {
    const failing = job(1, { conversationId: 'c1' });
    failing.update.mockRejectedValue(new Error('redis down'));
    const results = await backfillJobScopes({
      queues: [notify, removed],
      openQueue: async (name) => {
        if (name === 'removed') throw new Error('no redis');
        return fakeQueue({ waiting: [failing] });
      },
    });
    expect(results).toEqual([
      { queue: 'notify', updated: 0, alreadyScoped: 0, skipped: 0, failed: 1 },
      { queue: 'removed', updated: 0, alreadyScoped: 0, skipped: 0, failed: 1 },
    ]);
  });

  it('does nothing where this process cannot sign', async () => {
    mockConfig.internal.tokenSigningKey = '';
    const openQueue = jest.fn();
    await expect(backfillJobScopes({ queues: [notify], openQueue })).resolves.toEqual([]);
    expect(openQueue).not.toHaveBeenCalled();
  });
});
