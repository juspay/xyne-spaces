const mockConfig = {
  enc: { enableDbEncryption: true },
  internal: { scopeTokenSigningKey: '', scopeTokenVerifyKey: '', scopeTokenEnforce: false },
  otel: { serviceName: 'test' },
};
const context: { workspaceId: string | null } = { workspaceId: null };

jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/database/tenant/context', () => ({ currentWorkspaceId: () => context.workspaceId, getContextOrNull: () => null, currentRequest: () => null }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn() } }));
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
import { adoptedScope, JOB_SCOPE_FIELD, JobScopeRefused } from './jobScopeHooks';
import { currentJobScopeToken, runWithJobScope } from '@/services/scopeContext';
import { mintScopeToken, SCOPE_TOKEN_TYP } from '@/services/encryption/scopeToken';
import { ed25519KeyFromSeed, ed25519PublicKeyHex, signEdJws } from '@/services/edJws';
import { currentJobWorkspace } from '@/database/tenant/jobWorkspace';

const now = () => Math.floor(Date.now() / 1000);
const SEED = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
const OTHER_SEED = '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb';

type FakeQueue = { name: string; add: (...a: unknown[]) => Promise<unknown>; addBulk: (jobs: unknown[]) => Promise<unknown>; process: (...a: unknown[]) => unknown };
const originals = (Bull as unknown as { originals: Record<'add' | 'addBulk' | 'process', jest.Mock> }).originals;
const queue = (name: string) => new (Bull as unknown as new (n: string) => FakeQueue)(name);
const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as Record<string, unknown>;
/** The data the original add was called with last (at `at`: 1 for add(name, data, opts)). */
const queued = (at = 0) => originals.add.mock.calls.at(-1)?.[at] as Record<string, unknown>;

beforeEach(() => {
  jest.clearAllMocks();
  mockConfig.enc.enableDbEncryption = true;
  mockConfig.internal.scopeTokenSigningKey = SEED;
  mockConfig.internal.scopeTokenVerifyKey = '';
  mockConfig.internal.scopeTokenEnforce = false;
  context.workspaceId = 'ws1';
});

describe('queuing where the backend can sign', () => {
  it('signs a token for the context workspace, and keeps the data', async () => {
    await queue('notify').add({ conversationId: 'c1' });
    const data = queued();
    expect(claimsOf(data[JOB_SCOPE_FIELD] as string)).toEqual({ wid: 'ws1', sub: 'job:notify', iat: expect.any(Number), exp: expect.any(Number) });
    expect(data.conversationId).toBe('c1');
  });

  it('keeps add(name, data, opts) and addBulk', async () => {
    await queue('notify').add('named', { conversationId: 'c1' }, { delay: 60_000 });
    expect(originals.add.mock.calls[0][0]).toBe('named');
    expect(originals.add.mock.calls[0][2]).toEqual({ delay: 60_000 });
    expect(claimsOf(queued(1)[JOB_SCOPE_FIELD] as string)).toMatchObject({ wid: 'ws1', sub: 'job:notify' });
    await queue('notify').addBulk([{ data: { conversationId: 'c1' } }, { data: { conversationId: 'c2' } }]);
    const jobs = originals.addBulk.mock.calls[0][0] as Array<{ data: Record<string, unknown> }>;
    expect(jobs.map((j) => j.data.conversationId)).toEqual(['c1', 'c2']);
    expect(jobs.map((j) => claimsOf(j.data[JOB_SCOPE_FIELD] as string).wid)).toEqual(['ws1', 'ws1']);
  });

  it('never takes the workspace from the job data, nor passes on a token the data carries', async () => {
    await queue('notify').add({ conversationId: 'c1', workspaceId: 'ws2', [JOB_SCOPE_FIELD]: 'stale' });
    expect(claimsOf(queued()[JOB_SCOPE_FIELD] as string)).toMatchObject({ wid: 'ws1' });
  });

  it("inside a running job with no context, signs for the running token's workspace", async () => {
    context.workspaceId = null;
    const running = mintScopeToken({ wid: 'ws1', sub: 'job:x' });
    await runWithJobScope({ token: running, queue: 'x' }, () => queue('notify').add({ conversationId: 'c1' }));
    expect(claimsOf(queued()[JOB_SCOPE_FIELD] as string)).toMatchObject({ wid: 'ws1', sub: 'job:notify' });
  });

  it('queues without a token when there is no workspace context, and does not reject', async () => {
    context.workspaceId = null;
    await expect(queue('notify').add({ conversationId: 'c1' })).resolves.toBeDefined();
    expect(queued()).toEqual({ conversationId: 'c1' });
  });

  it('queues without a token from a running token that does not verify, when there is no context to go by', async () => {
    context.workspaceId = null;
    const forged = signEdJws(SCOPE_TOKEN_TYP, { wid: 'ws1', sub: 'job:x', iat: 1, exp: 9_999_999_999 }, ed25519KeyFromSeed(OTHER_SEED));
    await runWithJobScope({ token: forged, queue: 'x' }, () => queue('notify').add({ conversationId: 'c1' }));
    expect(queued()).toEqual({ conversationId: 'c1' });
  });

  it('queues data that is not an object as it is', async () => {
    await queue('notify').add('just a string', {});
    await queue('notify').add(['c1']);
    expect(originals.add.mock.calls[1][0]).toEqual(['c1']);
  });

  it('with SCOPE_TOKEN_ENFORCE on, rejects a job with no workspace context, and data that cannot carry a token', async () => {
    mockConfig.internal.scopeTokenEnforce = true;
    context.workspaceId = null;
    await expect(queue('notify').add({ conversationId: 'c1' })).rejects.toBeInstanceOf(JobScopeRefused);
    await expect(queue('notify').addBulk([{ data: { conversationId: 'c1' } }])).rejects.toBeInstanceOf(JobScopeRefused);
    context.workspaceId = 'ws1';
    await expect(queue('notify').add(['c1'])).rejects.toBeInstanceOf(JobScopeRefused);
    expect(originals.add).not.toHaveBeenCalled();
    expect(originals.addBulk).not.toHaveBeenCalled();
  });
});

describe('queuing in a worker (no signing key)', () => {
  let running: string;
  beforeEach(() => {
    running = mintScopeToken({ wid: 'ws1', sub: 'job:x' });
    mockConfig.internal.scopeTokenSigningKey = '';
    context.workspaceId = null;
  });

  it("copies the running job's token, delayed or not", async () => {
    await runWithJobScope({ token: running, queue: 'x' }, () => queue('notify').add({ conversationId: 'c1' }, { delay: 3_600_000 }));
    expect(queued(0)[JOB_SCOPE_FIELD]).toBe(running);
  });

  it("copies the running job's token for work in its own workspace, not another", async () => {
    context.workspaceId = 'ws1';
    await runWithJobScope({ token: running, queue: 'x' }, () => queue('notify').add({ conversationId: 'c1' }));
    expect(queued()[JOB_SCOPE_FIELD]).toBe(running);
    context.workspaceId = 'ws2';
    await runWithJobScope({ token: running, queue: 'x' }, () => queue('notify').add({ conversationId: 'c1' }));
    expect(queued()).toEqual({ conversationId: 'c1' });
  });

  it('copies the token into every job of an addBulk', async () => {
    await runWithJobScope({ token: running, queue: 'x' }, () => queue('notify').addBulk([{ data: { n: 1 } }, { data: { n: 2 } }]));
    const sent = originals.addBulk.mock.calls[0][0] as Array<{ data: Record<string, unknown> }>;
    expect(sent.map((j) => j.data[JOB_SCOPE_FIELD])).toEqual([running, running]);
  });

  it('queues without a token outside a job, and does not reject', async () => {
    await queue('notify').add({ conversationId: 'c1' });
    expect(queued()).toEqual({ conversationId: 'c1' });
  });

  it('forwards its own scope token to a job it queues', async () => {
    await runWithJobScope({ token: running, queue: 'x' }, () => queue('notify').add({ conversationId: 'c1' }));
    expect(queued()[JOB_SCOPE_FIELD]).toBe(running);
  });

  it('with SCOPE_TOKEN_ENFORCE on, rejects outside a job', async () => {
    mockConfig.internal.scopeTokenEnforce = true;
    await expect(queue('notify').add({ conversationId: 'c1' })).rejects.toBeInstanceOf(JobScopeRefused);
    expect(originals.add).not.toHaveBeenCalled();
  });
});

describe('running a job', () => {
  type Wrapped = (job: { id: number; data: unknown }) => Promise<unknown>;
  const wrap = (name: string, handler: (job: { data: unknown }) => unknown): Wrapped => {
    queue(name).process(handler);
    return originals.process.mock.calls.at(-1)?.at(-1) as Wrapped;
  };
  const tokened = (token: string, data: Record<string, unknown>) => ({ ...data, [JOB_SCOPE_FIELD]: token });

  it('runs a job with its token, taken out of its data', async () => {
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:notify' });
    const seen: unknown[] = [];
    const run = wrap('notify', (job) => seen.push(job.data, currentJobScopeToken()));
    await run({ id: 1, data: tokened(token, { conversationId: 'c1' }) });
    expect(seen).toEqual([{ conversationId: 'c1' }, token]);
  });

  it("pins the handler to its token's workspace", async () => {
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:notify' });
    const seen: unknown[] = [];
    const run = wrap('notify', () => seen.push(currentJobWorkspace()));
    await run({ id: 1, data: tokened(token, { conversationId: 'c1' }) });
    expect(seen).toEqual([{ queue: 'notify', workspaceId: 'ws1' }]);
    expect(currentJobWorkspace()).toBeUndefined();
  });

  it('runs a job with no token unscoped', async () => {
    const seen: unknown[] = [];
    const run = wrap('notify', (job) => seen.push(job.data, currentJobScopeToken(), currentJobWorkspace()));
    await run({ id: 1, data: { conversationId: 'c1' } });
    expect(seen).toEqual([{ conversationId: 'c1' }, undefined, undefined]);
  });

  it('runs a job whose token another key signed, a forged one, or an expired one, unscoped and without the token in its data', async () => {
    const seen: unknown[] = [];
    const run = wrap('notify', (job) => seen.push(job.data, currentJobScopeToken(), currentJobWorkspace()));
    const live = { wid: 'ws2', sub: 'job:notify', iat: now(), exp: now() + 60 };
    const foreign = signEdJws(SCOPE_TOKEN_TYP, live, ed25519KeyFromSeed(OTHER_SEED));
    const [h, , s] = mintScopeToken({ wid: 'ws1', sub: 'job:notify' }).split('.');
    const forged = `${h}.${Buffer.from(JSON.stringify(live)).toString('base64url')}.${s}`;
    const expired = signEdJws(SCOPE_TOKEN_TYP, { ...live, iat: now() - 100, exp: now() - 1 }, ed25519KeyFromSeed(SEED));
    const noExpiry = signEdJws(SCOPE_TOKEN_TYP, { wid: 'ws1', sub: 'job:notify' }, ed25519KeyFromSeed(SEED));
    for (const [id, token] of [foreign, forged, expired, noExpiry].entries()) await run({ id, data: tokened(token, { conversationId: 'c1' }) });
    expect(seen).toEqual(Array.from({ length: 4 }, () => [{ conversationId: 'c1' }, undefined, undefined]).flat());
  });

  it('verifies with SCOPE_TOKEN_VERIFY_KEY in a worker without SCOPE_TOKEN_SIGNING_KEY', async () => {
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:notify' });
    mockConfig.internal.scopeTokenSigningKey = '';
    mockConfig.internal.scopeTokenVerifyKey = ed25519PublicKeyHex(ed25519KeyFromSeed(SEED));
    const seen: unknown[] = [];
    await wrap('notify', () => seen.push(currentJobScopeToken(), currentJobWorkspace()))({ id: 1, data: tokened(token, { conversationId: 'c1' }) });
    expect(seen).toEqual([token, { queue: 'notify', workspaceId: 'ws1' }]);
  });

  it('runs a job unscoped where neither key is set', async () => {
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:notify' });
    mockConfig.internal.scopeTokenSigningKey = '';
    const seen: unknown[] = [];
    await wrap('notify', (job) => seen.push(job.data, currentJobScopeToken(), currentJobWorkspace()))({ id: 1, data: tokened(token, { conversationId: 'c1' }) });
    expect(seen).toEqual([{ conversationId: 'c1' }, undefined, undefined]);
  });

  it('with SCOPE_TOKEN_ENFORCE on, refuses a job with no token, a bad token, an expired one, or no key to verify with', async () => {
    mockConfig.internal.scopeTokenEnforce = true;
    const handler = jest.fn();
    const run = wrap('notify', handler);
    await expect(run({ id: 1, data: { conversationId: 'c1' } })).rejects.toThrow(/has no scope token/);
    const foreign = signEdJws(SCOPE_TOKEN_TYP, { wid: 'ws2', sub: 'job:notify', iat: now(), exp: now() + 60 }, ed25519KeyFromSeed(OTHER_SEED));
    await expect(run({ id: 2, data: tokened(foreign, { conversationId: 'c1' }) })).rejects.toThrow(/does not verify/);
    const expired = signEdJws(SCOPE_TOKEN_TYP, { wid: 'ws1', sub: 'job:notify', iat: now() - 100, exp: now() - 1 }, ed25519KeyFromSeed(SEED));
    await expect(run({ id: 3, data: tokened(expired, { conversationId: 'c1' }) })).rejects.toBeInstanceOf(JobScopeRefused);
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:notify' });
    mockConfig.internal.scopeTokenSigningKey = '';
    await expect(run({ id: 4, data: tokened(token, { conversationId: 'c1' }) })).rejects.toThrow(/SCOPE_TOKEN_VERIFY_KEY/);
    expect(handler).not.toHaveBeenCalled();
  });

  it('keeps a callback handler in callback style, and with SCOPE_TOKEN_ENFORCE on refuses through its callback', async () => {
    const done = jest.fn();
    const handler = jest.fn();
    queue('notify').process((_job: unknown, _done: unknown) => handler());
    const run = originals.process.mock.calls.at(-1)?.at(-1) as (job: unknown, done: unknown) => unknown;
    expect(run.length).toBe(2);
    run({ id: 1, data: {} }, done);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(done).not.toHaveBeenCalled();
    mockConfig.internal.scopeTokenEnforce = true;
    run({ id: 2, data: {} }, done);
    expect(done).toHaveBeenCalledWith(expect.any(JobScopeRefused));
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe('adoptedScope', () => {
  const token = () => mintScopeToken({ wid: 'ws1', sub: 'job:notify' });

  it('is the token, its queue and its workspace for a valid token', () => {
    const t = token();
    expect(adoptedScope('notify', t, 'item 1')).toEqual({ token: t, queue: 'notify', workspaceId: 'ws1' });
  });

  it('is undefined for no token or an invalid one, with SCOPE_TOKEN_ENFORCE off', () => {
    expect(adoptedScope('notify', undefined, 'item 1')).toBeUndefined();
    expect(adoptedScope('notify', 'not.a.token', 'item 1')).toBeUndefined();
    const foreign = signEdJws(SCOPE_TOKEN_TYP, { wid: 'ws1', sub: 'job:notify', iat: now(), exp: now() + 60 }, ed25519KeyFromSeed(OTHER_SEED));
    expect(adoptedScope('notify', foreign, 'item 1')).toBeUndefined();
  });

  it('throws JobScopeRefused with SCOPE_TOKEN_ENFORCE on', () => {
    mockConfig.internal.scopeTokenEnforce = true;
    expect(() => adoptedScope('notify', undefined, 'item 1')).toThrow(JobScopeRefused);
    expect(() => adoptedScope('notify', 'not.a.token', 'item 1')).toThrow(/item 1: its scope token does not verify/);
  });
});
