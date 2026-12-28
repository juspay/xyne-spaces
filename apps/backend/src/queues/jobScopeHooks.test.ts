const mockConfig = {
  enc: { enableDbEncryption: true },
  internal: { tokenSigningKey: '' },
};
const context: { workspaceId: string | null } = { workspaceId: null };

jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/database/tenant/context', () => ({ currentWorkspaceId: () => context.workspaceId, getContextOrNull: () => null, currentRequest: () => null }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn() } }));
jest.mock('@/services/scopeParent', () => ({ ...jest.requireActual('@/services/scopeParent'), workspaceOfParent: jest.fn(), orgOfWorkspace: jest.fn() }));
jest.mock('@/services/deriveScopeToken', () => ({ deriveScopeToken: jest.fn() }));
jest.mock(
  './registry',
  () => {
    const defs: Record<string, unknown> = {
      notify: { name: 'notify', token: 'perParent', parentOf: (d: { conversationId: string }) => ({ kind: 'conversation', id: d.conversationId }) },
      broken: {
        name: 'broken',
        token: 'perParent',
        parentOf: () => {
          throw new Error('no id');
        },
      },
      orgwide: { name: 'orgwide', token: 'perParent', parentOf: (d: { orgId: string }) => ({ kind: 'org', id: d.orgId }) },
      cron: { name: 'cron', token: 'none', reason: 'system sweep' },
    };
    return { queueDefOf: (name: string) => defs[name] };
  },
);
// A stand-in for Bull: the hooks wrap its prototype's add, addBulk and process.
jest.mock('bull', () => {
  const originals = {
    add: jest.fn(async (...args: unknown[]) => args),
    addBulk: jest.fn(async (jobs: unknown[]) => jobs),
    process: jest.fn((...args: unknown[]) => args),
  };
  class FakeQueue {
    static originals = originals;
    constructor(public name: string) {}
  }
  Object.assign(FakeQueue.prototype, originals);
  return { __esModule: true, default: FakeQueue };
});

import Bull from 'bull';
import { childScopeToken, JOB_PARENT_FIELD, JOB_SCOPE_FIELD, JobScopeRefused } from './jobScopeHooks';
import { currentJobParent, currentJobScopeToken, runWithJobScope } from '@/services/scopeContext';
import { mintScopeToken } from '@/services/encryption/scopeToken';
import { ed25519KeyFromSeed, signEdJws } from '@/services/edJws';
import { orgOfWorkspace, workspaceOfParent } from '@/services/scopeParent';
import { deriveScopeToken } from '@/services/deriveScopeToken';

const SEED = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';

type FakeQueue = { name: string; add: (...a: unknown[]) => Promise<unknown>; addBulk: (jobs: unknown[]) => Promise<unknown>; process: (...a: unknown[]) => unknown };
const originals = (Bull as unknown as { originals: Record<'add' | 'addBulk' | 'process', jest.Mock> }).originals;
const queue = (name: string) => new (Bull as unknown as new (n: string) => FakeQueue)(name);
const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as Record<string, unknown>;
const conv = (id: string) => ({ kind: 'conversation', id }) as const;
/** The data the original add was called with last (at `at`: 1 for add(name, data, opts)). */
const queued = (at = 0) => originals.add.mock.calls.at(-1)?.[at] as Record<string, unknown>;

beforeEach(() => {
  jest.clearAllMocks();
  mockConfig.enc.enableDbEncryption = true;
  mockConfig.internal.tokenSigningKey = SEED;
  context.workspaceId = 'ws1';
  jest.mocked(workspaceOfParent).mockResolvedValue('ws1');
  jest.mocked(orgOfWorkspace).mockResolvedValue('o1');
});

describe('queuing where the backend can sign', () => {
  it("signs a token for the job's parent, in the context workspace", async () => {
    await queue('notify').add({ conversationId: 'c1' });
    const data = queued();
    expect(data[JOB_PARENT_FIELD]).toBe('conversation:c1');
    expect(claimsOf(data[JOB_SCOPE_FIELD] as string)).toEqual({ wid: 'ws1', sub: 'job:notify', parent: 'conversation:c1' });
    expect(data.conversationId).toBe('c1');
    expect(workspaceOfParent).toHaveBeenCalledWith(conv('c1'));
  });

  it('keeps add(name, data, opts) and addBulk', async () => {
    await queue('notify').add('named', { conversationId: 'c1' }, { delay: 60_000 });
    expect(originals.add.mock.calls[0][0]).toBe('named');
    expect(originals.add.mock.calls[0][2]).toEqual({ delay: 60_000 });
    expect(claimsOf(queued(1)[JOB_SCOPE_FIELD] as string)).not.toHaveProperty('exp');
    await queue('notify').addBulk([{ data: { conversationId: 'c1' } }, { data: { conversationId: 'c2' } }]);
    const jobs = originals.addBulk.mock.calls[0][0] as Array<{ data: Record<string, unknown> }>;
    expect(jobs.map((j) => j.data[JOB_PARENT_FIELD])).toEqual(['conversation:c1', 'conversation:c2']);
  });

  it("throws when the parent is in another workspace, or none, or there's no workspace to compare with", async () => {
    jest.mocked(workspaceOfParent).mockResolvedValueOnce('ws2');
    await expect(queue('notify').add({ conversationId: 'c1' })).rejects.toBeInstanceOf(JobScopeRefused);
    jest.mocked(workspaceOfParent).mockResolvedValueOnce(null);
    await expect(queue('notify').add({ conversationId: 'c1' })).rejects.toBeInstanceOf(JobScopeRefused);
    context.workspaceId = null;
    await expect(queue('notify').add({ conversationId: 'c1' })).rejects.toBeInstanceOf(JobScopeRefused);
    expect(originals.add).not.toHaveBeenCalled();
  });

  it("inside a running job, compares with the running token's workspace", async () => {
    context.workspaceId = null;
    const running = mintScopeToken({ wid: 'ws1', sub: 'job:x', parent: conv('c0') });
    await runWithJobScope({ token: running, queue: 'x' }, () => queue('notify').add({ conversationId: 'c1' }));
    expect(claimsOf(queued()[JOB_SCOPE_FIELD] as string)).toMatchObject({ wid: 'ws1', parent: 'conversation:c1' });
  });

  it('refuses an undeclared queue, data that names no parent, and data that is not an object', async () => {
    await expect(queue('undeclared').add({ conversationId: 'c1' })).rejects.toThrow(/not declared/);
    await expect(queue('broken').add({})).rejects.toBeInstanceOf(JobScopeRefused);
    await expect(queue('notify').add({ conversationId: '' })).rejects.toBeInstanceOf(JobScopeRefused);
    await expect(queue('notify').add('just a string', {})).rejects.toBeInstanceOf(JobScopeRefused);
    await expect(queue('notify').add(['c1'])).rejects.toBeInstanceOf(JobScopeRefused);
    expect(originals.add).not.toHaveBeenCalled();
  });

  it('queues a tokenless job as it is, without an inherited token', async () => {
    const running = mintScopeToken({ wid: 'ws1', sub: 'job:x', parent: conv('c0') });
    await runWithJobScope({ token: running, queue: 'x' }, () => queue('cron').add({ a: 1, [JOB_SCOPE_FIELD]: 'old', [JOB_PARENT_FIELD]: 'conversation:c0' }));
    expect(queued()).toEqual({ a: 1 });
    await queue('cron').add('plain');
    expect(queued()).toBe('plain');
    expect(workspaceOfParent).not.toHaveBeenCalled();
  });
});

describe('queuing org-wide work where the backend can sign', () => {
  it("signs { oid, sub, parent }, with no workspace, when the parent is the context workspace's org", async () => {
    await queue('orgwide').add({ orgId: 'o1' });
    const data = queued();
    expect(data[JOB_PARENT_FIELD]).toBe('org:o1');
    expect(claimsOf(data[JOB_SCOPE_FIELD] as string)).toEqual({ oid: 'o1', sub: 'job:orgwide', parent: 'org:o1' });
    expect(orgOfWorkspace).toHaveBeenCalledWith('ws1');
    expect(workspaceOfParent).not.toHaveBeenCalled();
  });

  it('throws for another org, an unknown workspace, or no context', async () => {
    await expect(queue('orgwide').add({ orgId: 'o2' })).rejects.toThrow(/org o1/);
    jest.mocked(orgOfWorkspace).mockResolvedValue(null);
    await expect(queue('orgwide').add({ orgId: 'o1' })).rejects.toBeInstanceOf(JobScopeRefused);
    context.workspaceId = null;
    await expect(queue('orgwide').add({ orgId: 'o1' })).rejects.toThrow(/no org context/);
  });

  it("inside a running org job, compares with the running token's org", async () => {
    context.workspaceId = null;
    const running = mintScopeToken({ oid: 'o1', sub: 'job:x', parent: { kind: 'org', id: 'o1' } });
    await runWithJobScope({ token: running, queue: 'x' }, () => queue('orgwide').add({ orgId: 'o1' }));
    expect(claimsOf(queued()[JOB_SCOPE_FIELD] as string)).toEqual({ oid: 'o1', sub: 'job:orgwide', parent: 'org:o1' });
    await expect(runWithJobScope({ token: running, queue: 'x' }, () => queue('orgwide').add({ orgId: 'o2' }))).rejects.toBeInstanceOf(JobScopeRefused);
    expect(orgOfWorkspace).not.toHaveBeenCalled();
  });
});

describe('queuing in a worker (no signing key)', () => {
  let running: string;
  let org: string;
  beforeEach(() => {
    running = mintScopeToken({ wid: 'ws1', sub: 'job:x', parent: conv('c1') });
    org = mintScopeToken({ oid: 'o1', sub: 'job:x', parent: { kind: 'org', id: 'o1' } });
    mockConfig.internal.tokenSigningKey = '';
    context.workspaceId = null;
  });

  it("copies the running job's token for the same parent, delayed or not", async () => {
    await runWithJobScope({ token: running, queue: 'x', parent: conv('c1') }, () => queue('notify').add({ conversationId: 'c1' }, { delay: 3_600_000 }));
    expect(queued(0)[JOB_SCOPE_FIELD]).toBe(running);
    expect(deriveScopeToken).not.toHaveBeenCalled();
  });

  it('asks the backend to derive a token for another parent', async () => {
    jest.mocked(deriveScopeToken).mockResolvedValue('derived');
    await runWithJobScope({ token: running, queue: 'x', parent: conv('c1') }, () => queue('notify').add({ conversationId: 'c2' }));
    expect(deriveScopeToken).toHaveBeenCalledWith(running, conv('c2'));
    expect(queued()).toMatchObject({ [JOB_SCOPE_FIELD]: 'derived', [JOB_PARENT_FIELD]: 'conversation:c2' });
    expect(workspaceOfParent).not.toHaveBeenCalled();
  });

  it("goes by the running token's own parent, not the ambient one", async () => {
    jest.mocked(deriveScopeToken).mockResolvedValue('derived');
    await runWithJobScope({ token: running, queue: 'x', parent: conv('c2') }, () => queue('notify').add({ conversationId: 'c2' }));
    expect(queued()[JOB_SCOPE_FIELD]).toBe('derived');
  });

  it("copies a running org job's token for the same org, and derives none for another", async () => {
    await runWithJobScope({ token: org, queue: 'x' }, () => queue('orgwide').add({ orgId: 'o1' }));
    expect(queued()[JOB_SCOPE_FIELD]).toBe(org);
    jest.mocked(deriveScopeToken).mockRejectedValue(new Error('HTTP 403'));
    await expect(runWithJobScope({ token: org, queue: 'x' }, () => queue('orgwide').add({ orgId: 'o2' }))).rejects.toThrow(/403/);
    expect(orgOfWorkspace).not.toHaveBeenCalled();
  });

  it('throws with no running token, or a user access token', async () => {
    await expect(queue('notify').add({ conversationId: 'c1' })).rejects.toBeInstanceOf(JobScopeRefused);
    const access = signEdJws('xyne-access', { sub: 'u1', workspaceId: 'ws1' }, ed25519KeyFromSeed(SEED));
    await expect(runWithJobScope({ token: access, queue: 'http' }, () => childScopeToken('notify', conv('c1')))).rejects.toBeInstanceOf(JobScopeRefused);
    expect(deriveScopeToken).not.toHaveBeenCalled();
  });
});

describe('running a job', () => {
  type Wrapped = (job: { id: number; data: unknown }) => Promise<unknown>;
  const wrap = (name: string, handler: (job: { data: unknown }) => unknown): Wrapped => {
    queue(name).process(handler);
    return originals.process.mock.calls.at(-1)?.at(-1) as Wrapped;
  };

  it("runs a job with its token and parent, taken out of its data", async () => {
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:notify', parent: conv('c1') });
    const seen: unknown[] = [];
    const run = wrap('notify', (job) => seen.push(job.data, currentJobScopeToken(), currentJobParent()));
    await run({ id: 1, data: { conversationId: 'c1', [JOB_SCOPE_FIELD]: token, [JOB_PARENT_FIELD]: 'conversation:c1' } });
    expect(seen).toEqual([{ conversationId: 'c1' }, token, conv('c1')]);
  });

  it('refuses a job with no token, or one whose token is for another parent', async () => {
    const handler = jest.fn();
    const run = wrap('notify', handler);
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:notify', parent: conv('c1') });
    await expect(run({ id: 1, data: { conversationId: 'c2' } })).rejects.toBeInstanceOf(JobScopeRefused);
    await expect(run({ id: 2, data: { conversationId: 'c2', [JOB_SCOPE_FIELD]: token, [JOB_PARENT_FIELD]: 'conversation:c2' } })).rejects.toThrow(/another parent/);
    await expect(run({ id: 3, data: { conversationId: 'c1', [JOB_SCOPE_FIELD]: token } })).rejects.toBeInstanceOf(JobScopeRefused);
    expect(handler).not.toHaveBeenCalled();
  });

  it('runs a tokenless queue with no token', async () => {
    const seen: unknown[] = [];
    const run = wrap('cron', (job) => seen.push(job.data, currentJobScopeToken()));
    await run({ id: 1, data: { a: 1, [JOB_SCOPE_FIELD]: 'stray' } });
    expect(seen).toEqual([{ a: 1 }, undefined]);
  });

  it('keeps a callback handler in callback style', async () => {
    const done = jest.fn();
    queue('notify').process((_job: unknown, _done: unknown) => undefined);
    const run = originals.process.mock.calls.at(-1)?.at(-1) as (job: unknown, done: unknown) => unknown;
    expect(run.length).toBe(2);
    run({ id: 1, data: {} }, done);
    expect(done).toHaveBeenCalledWith(expect.any(JobScopeRefused));
  });
});
