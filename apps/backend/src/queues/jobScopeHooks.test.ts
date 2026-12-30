const mockConfig = {
  enc: { enableDbEncryption: true },
  internal: { tokenSigningKey: '', tokenVerifyKey: '' },
};
const context: { workspaceId: string | null } = { workspaceId: null };

jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/database/tenant/context', () => ({ currentWorkspaceId: () => context.workspaceId, getContextOrNull: () => null, currentRequest: () => null }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn() } }));
jest.mock('@/services/scopeParent', () => ({ ...jest.requireActual('@/services/scopeParent'), workspaceOfParent: jest.fn() }));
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
      removed: { name: 'removed', token: 'perParent', parentOf: (d: { messageId: string }) => ({ kind: 'message', id: d.messageId, gone: true }) },
      login: { name: 'login', token: 'perParent', parentOf: (d: { id: string }) => ({ kind: 'workspaceLogin', id: d.id }) },
    };
    return { queueDefOf: (name: string) => defs[name], DISABLED_QUEUES: new Set(['sweep']) };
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
import { mintScopeToken, SCOPE_TOKEN_TYP } from '@/services/encryption/scopeToken';
import { ed25519KeyFromSeed, ed25519PublicKeyHex, signEdJws } from '@/services/edJws';
import { currentJobWorkspace } from '@/database/tenant/jobWorkspace';
import { workspaceOfParent } from '@/services/scopeParent';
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
  mockConfig.internal.tokenVerifyKey = '';
  context.workspaceId = 'ws1';
  jest.mocked(workspaceOfParent).mockResolvedValue('ws1');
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

  it("refuses to sign from a running token that does not verify, when there is no context to go by", async () => {
    context.workspaceId = null;
    const other = '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb';
    const forged = signEdJws(SCOPE_TOKEN_TYP, { wid: 'ws1', sub: 'job:x', parent: 'conversation:c0' }, ed25519KeyFromSeed(other));
    await expect(runWithJobScope({ token: forged, queue: 'x' }, () => queue('notify').add({ conversationId: 'c1' }))).rejects.toThrow(/does not verify/);
    expect(originals.add).not.toHaveBeenCalled();
    expect(workspaceOfParent).not.toHaveBeenCalled();
  });

  it('drops an add to a disabled queue without throwing, and starts no processor for it', async () => {
    await expect(queue('sweep').add('tick', {}, { repeat: { every: 60_000 } })).resolves.toBeUndefined();
    await expect(queue('sweep').addBulk([{ data: {} }])).resolves.toEqual([]);
    await queue('sweep').process(() => undefined);
    expect(originals.add).not.toHaveBeenCalled();
    expect(originals.addBulk).not.toHaveBeenCalled();
    expect(originals.process).not.toHaveBeenCalled();
  });

  it('refuses an undeclared queue, data that names no parent, and data that is not an object', async () => {
    await expect(queue('undeclared').add({ conversationId: 'c1' })).rejects.toThrow(/not declared/);
    await expect(queue('broken').add({})).rejects.toBeInstanceOf(JobScopeRefused);
    await expect(queue('notify').add({ conversationId: '' })).rejects.toBeInstanceOf(JobScopeRefused);
    await expect(queue('notify').add('just a string', {})).rejects.toBeInstanceOf(JobScopeRefused);
    await expect(queue('notify').add(['c1'])).rejects.toBeInstanceOf(JobScopeRefused);
    expect(originals.add).not.toHaveBeenCalled();
  });

  it('refuses a job for a workspace login, which only sign-out names', async () => {
    await expect(queue('login').add({ id: 'wsa1' })).rejects.toThrow(/workspaceLogin/);
    expect(workspaceOfParent).not.toHaveBeenCalled();
    expect(originals.add).not.toHaveBeenCalled();
  });
});

describe('queuing a job for a deleted row where the backend can sign', () => {
  it('signs for the context workspace when the row is already deleted, or still in that workspace', async () => {
    jest.mocked(workspaceOfParent).mockResolvedValueOnce(null);
    await queue('removed').add({ messageId: 'm1' });
    const data = queued();
    expect(data[JOB_PARENT_FIELD]).toBe('message:m1');
    expect(claimsOf(data[JOB_SCOPE_FIELD] as string)).toEqual({ wid: 'ws1', sub: 'job:removed', parent: 'message:m1' });
    expect(workspaceOfParent).toHaveBeenCalledWith({ kind: 'message', id: 'm1' });
    await queue('removed').add({ messageId: 'm2' });
    expect(claimsOf(queued()[JOB_SCOPE_FIELD] as string)).toMatchObject({ wid: 'ws1', parent: 'message:m2' });
  });

  it('refuses when the row still exists in another workspace', async () => {
    jest.mocked(workspaceOfParent).mockResolvedValueOnce('ws2');
    await expect(queue('removed').add({ messageId: 'm1' })).rejects.toThrow(/in workspace ws2/);
    expect(originals.add).not.toHaveBeenCalled();
  });

  it('never takes the workspace from the job data', async () => {
    await queue('removed').add({ messageId: 'm1', workspaceId: 'ws2' });
    expect(claimsOf(queued()[JOB_SCOPE_FIELD] as string)).toMatchObject({ wid: 'ws1' });
  });

  it("inside a running job, signs for the running token's workspace", async () => {
    context.workspaceId = null;
    jest.mocked(workspaceOfParent).mockResolvedValueOnce(null);
    const running = mintScopeToken({ wid: 'ws1', sub: 'job:x', parent: conv('c0') });
    await runWithJobScope({ token: running, queue: 'x' }, () => queue('removed').add({ messageId: 'm1', workspaceId: 'ws2' }));
    expect(claimsOf(queued()[JOB_SCOPE_FIELD] as string)).toEqual({ wid: 'ws1', sub: 'job:removed', parent: 'message:m1' });
  });

  it('throws with no workspace to sign for', async () => {
    context.workspaceId = null;
    await expect(queue('removed').add({ messageId: 'm1', workspaceId: 'ws1' })).rejects.toThrow(/no workspace context/);
    expect(originals.add).not.toHaveBeenCalled();
  });
});

describe('queuing in a worker (no signing key)', () => {
  let running: string;
  beforeEach(() => {
    running = mintScopeToken({ wid: 'ws1', sub: 'job:x', parent: conv('c1') });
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
    expect(deriveScopeToken).toHaveBeenCalledWith(running, conv('c2'), { gone: undefined });
    expect(queued()).toMatchObject({ [JOB_SCOPE_FIELD]: 'derived', [JOB_PARENT_FIELD]: 'conversation:c2' });
    expect(workspaceOfParent).not.toHaveBeenCalled();
  });

  it('derives at most 8 tokens of one addBulk at a time, in order', async () => {
    let open = 0;
    let most = 0;
    jest.mocked(deriveScopeToken).mockImplementation(async (_running, parent) => {
      most = Math.max(most, ++open);
      await new Promise((resolve) => setTimeout(resolve, 1));
      open -= 1;
      return `derived-${parent.id}`;
    });
    const jobs = Array.from({ length: 20 }, (_, i) => ({ data: { conversationId: `c${i + 2}` } }));
    await runWithJobScope({ token: running, queue: 'x' }, () => queue('notify').addBulk(jobs));
    expect(most).toBeLessThanOrEqual(8);
    const sent = originals.addBulk.mock.calls[0][0] as Array<{ data: Record<string, unknown> }>;
    expect(sent.map((j) => j.data[JOB_SCOPE_FIELD])).toEqual(jobs.map((j) => `derived-${j.data.conversationId}`));
  });

  it("goes by the running token's own parent, not the ambient one", async () => {
    jest.mocked(deriveScopeToken).mockResolvedValue('derived');
    await runWithJobScope({ token: running, queue: 'x', parent: conv('c2') }, () => queue('notify').add({ conversationId: 'c2' }));
    expect(queued()[JOB_SCOPE_FIELD]).toBe('derived');
  });

  it('asks the backend to derive a token for a deleted row, saying it is gone', async () => {
    jest.mocked(deriveScopeToken).mockResolvedValue('derived');
    await runWithJobScope({ token: running, queue: 'x', parent: conv('c1') }, () => queue('removed').add({ messageId: 'm1' }));
    expect(deriveScopeToken).toHaveBeenCalledWith(running, { kind: 'message', id: 'm1' }, { gone: true });
    expect(queued()).toMatchObject({ [JOB_SCOPE_FIELD]: 'derived', [JOB_PARENT_FIELD]: 'message:m1' });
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

  it("refuses a job whose data names another parent than its token's, or none", async () => {
    const handler = jest.fn();
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:notify', parent: conv('c1') });
    const run = wrap('notify', handler);
    await expect(run({ id: 1, data: { conversationId: 'c2', [JOB_SCOPE_FIELD]: token, [JOB_PARENT_FIELD]: 'conversation:c1' } })).rejects.toThrow(/its data is for conversation:c2/);
    const broken = wrap('broken', handler);
    await expect(broken({ id: 2, data: { [JOB_SCOPE_FIELD]: token, [JOB_PARENT_FIELD]: 'conversation:c1' } })).rejects.toThrow(/names no parent/);
    expect(handler).not.toHaveBeenCalled();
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

describe("a running job's verified token and workspace pin", () => {
  type Wrapped = (job: { id: number; data: unknown }) => Promise<unknown>;
  const wrap = (name: string, handler: (job: { data: unknown }) => unknown): Wrapped => {
    queue(name).process(handler);
    return originals.process.mock.calls.at(-1)?.at(-1) as Wrapped;
  };
  const tokened = (token: string, parent: string, data: Record<string, unknown>) => ({ ...data, [JOB_SCOPE_FIELD]: token, [JOB_PARENT_FIELD]: parent });
  const OTHER_SEED = '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb';

  it("pins the handler to its token's workspace", async () => {
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:notify', parent: conv('c1') });
    const seen: unknown[] = [];
    const run = wrap('notify', () => seen.push(currentJobWorkspace()));
    await run({ id: 1, data: tokened(token, 'conversation:c1', { conversationId: 'c1' }) });
    expect(seen).toEqual([{ queue: 'notify', workspaceId: 'ws1' }]);
    expect(currentJobWorkspace()).toBeUndefined();
  });

  it('runs a job for a deleted row that is gone or still in its token\'s workspace, pinned to that workspace', async () => {
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:removed', parent: { kind: 'message', id: 'm1' } });
    const seen: unknown[] = [];
    const run = wrap('removed', () => seen.push(currentJobWorkspace()));
    jest.mocked(workspaceOfParent).mockResolvedValueOnce(null);
    await run({ id: 1, data: tokened(token, 'message:m1', { messageId: 'm1' }) });
    await run({ id: 2, data: tokened(token, 'message:m1', { messageId: 'm1' }) });
    expect(seen).toEqual([
      { queue: 'removed', workspaceId: 'ws1' },
      { queue: 'removed', workspaceId: 'ws1' },
    ]);
    expect(workspaceOfParent).toHaveBeenCalledWith({ kind: 'message', id: 'm1' });
  });

  it("refuses a job for a deleted row that still exists in another workspace than its token's", async () => {
    const handler = jest.fn();
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:removed', parent: { kind: 'message', id: 'm1' } });
    jest.mocked(workspaceOfParent).mockResolvedValue('ws2');
    await expect(wrap('removed', handler)({ id: 1, data: tokened(token, 'message:m1', { messageId: 'm1' }) })).rejects.toThrow(/in workspace ws2/);
    const done = jest.fn();
    queue('removed').process((_job: unknown, _done: unknown) => handler());
    const run = originals.process.mock.calls.at(-1)?.at(-1) as (job: unknown, done: unknown) => Promise<unknown>;
    await run({ id: 2, data: tokened(token, 'message:m1', { messageId: 'm1' }) }, done);
    expect(done).toHaveBeenCalledWith(expect.any(JobScopeRefused));
    expect(handler).not.toHaveBeenCalled();
  });

  it('refuses a token for a whole workspace (no such parent)', async () => {
    const handler = jest.fn();
    const whole = signEdJws(SCOPE_TOKEN_TYP, { wid: 'ws1', sub: 'job:notify', parent: 'workspace:ws1' }, ed25519KeyFromSeed(SEED));
    await expect(wrap('notify', handler)({ id: 1, data: tokened(whole, 'workspace:ws1', { conversationId: 'c1' }) })).rejects.toThrow(/another parent/);
    expect(handler).not.toHaveBeenCalled();
  });

  it('verifies with TOKEN_VERIFY_KEY in a worker without TOKEN_SIGNING_KEY', async () => {
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:notify', parent: conv('c1') });
    mockConfig.internal.tokenSigningKey = '';
    mockConfig.internal.tokenVerifyKey = ed25519PublicKeyHex(ed25519KeyFromSeed(SEED));
    const handler = jest.fn();
    await wrap('notify', handler)({ id: 1, data: tokened(token, 'conversation:c1', { conversationId: 'c1' }) });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('refuses a token another key signed, or a forged one, before the handler runs', async () => {
    const handler = jest.fn();
    const run = wrap('notify', handler);
    const foreign = signEdJws(SCOPE_TOKEN_TYP, { wid: 'ws2', sub: 'job:notify', parent: 'conversation:c1' }, ed25519KeyFromSeed(OTHER_SEED));
    await expect(run({ id: 1, data: tokened(foreign, 'conversation:c1', { conversationId: 'c1' }) })).rejects.toThrow(/does not verify/);
    const [h, , s] = mintScopeToken({ wid: 'ws1', sub: 'job:notify', parent: conv('c1') }).split('.');
    const body = Buffer.from(JSON.stringify({ wid: 'ws2', sub: 'job:notify', parent: 'conversation:c1' })).toString('base64url');
    await expect(run({ id: 2, data: tokened(`${h}.${body}.${s}`, 'conversation:c1', { conversationId: 'c1' }) })).rejects.toBeInstanceOf(JobScopeRefused);
    expect(handler).not.toHaveBeenCalled();
  });

  it('refuses every job where neither key is set', async () => {
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:notify', parent: conv('c1') });
    mockConfig.internal.tokenSigningKey = '';
    const handler = jest.fn();
    await expect(wrap('notify', handler)({ id: 1, data: tokened(token, 'conversation:c1', { conversationId: 'c1' }) })).rejects.toThrow(/TOKEN_VERIFY_KEY/);
    expect(handler).not.toHaveBeenCalled();
  });
});
