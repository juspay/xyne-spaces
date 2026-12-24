const mockConfig = {
  enc: { enableDbEncryption: true },
  internal: { tokenSignKey: '', scopeJobTokens: 'log' as 'off' | 'log' | 'enforce' },
};
const context: { workspaceId: string | null } = { workspaceId: null };

jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/database/tenant/context', () => ({ currentWorkspaceId: () => context.workspaceId, getContextOrNull: () => null, currentRequest: () => null }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn() } }));

import { allowTokenless, scopeTokenForJob } from './jobScopeHooks';
import { runWithJobScope } from '@/services/scopeContext';
import { scopeTokenWorkspace } from '@/services/encryption/scopeToken';
import { ed25519KeyFromSeed, signEdJws } from '@/services/edJws';
import { queuedScopeToken } from '@/services/scopeHeaders';

const SEED = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';

const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as Record<string, unknown>;

beforeEach(() => {
  mockConfig.enc.enableDbEncryption = true;
  mockConfig.internal.tokenSignKey = SEED;
  mockConfig.internal.scopeJobTokens = 'log';
  context.workspaceId = 'ws1';
});

describe('scopeTokenForJob', () => {
  it('in a deployment that signs: the context workspace, valid around the run time', () => {
    const now = 1_800_000_000_000;
    const token = scopeTokenForJob('notify', { delay: 3_600_000, jobId: 'n1' }, now)!;
    expect(claimsOf(token)).toMatchObject({ wid: 'ws1', sub: 'job:notify', ids: ['n1'], nbf: 1_800_003_540, exp: 1_800_004_500 });
  });

  it('none for a repeatable job or with no workspace context', () => {
    expect(scopeTokenForJob('cron', { repeat: { every: 60_000 } })).toBeUndefined();
    context.workspaceId = null;
    expect(scopeTokenForJob('notify', {})).toBeUndefined();
  });

  it('in a worker: the running job token for an immediate child, none for a delayed one', () => {
    const parent = scopeTokenForJob('ingest', {})!;
    mockConfig.internal.tokenSignKey = '';
    runWithJobScope({ token: parent, queue: 'ingest' }, () => {
      expect(scopeTokenWorkspace(scopeTokenForJob('vespa', {})!)).toBe('ws1');
      expect(scopeTokenForJob('remind', { delay: 60_000 })).toBeUndefined();
    });
    expect(scopeTokenForJob('vespa', {})).toBeUndefined();
  });

  it('in the backend too: an immediate child of a running job carries that job token', () => {
    const parent = scopeTokenForJob('ingest', {})!;
    context.workspaceId = 'ws2';
    runWithJobScope({ token: parent, queue: 'ingest' }, () => {
      expect(scopeTokenForJob('vespa', {})).toBe(parent);
    });
  });
});

describe('a user access token running (adopted from an internal hop)', () => {
  const accessToken = signEdJws('xyne-access', { sub: 'u1', workspaceId: 'ws3', memberId: 'm1', exp: 9_999_999_999 }, ed25519KeyFromSeed(SEED));

  it('is never copied into a job: a scope token is signed for its workspace where this process can sign', () => {
    context.workspaceId = null;
    runWithJobScope({ token: accessToken, queue: 'http:POST /internal/x' }, () => {
      const token = scopeTokenForJob('vespa', {})!;
      expect(token).not.toBe(accessToken);
      expect(JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString()).typ).toBe('enc-scope');
      expect(claimsOf(token)).toMatchObject({ wid: 'ws3', sub: 'job:vespa' });
      // the context workspace when there is one
      context.workspaceId = 'ws1';
      expect(claimsOf(scopeTokenForJob('vespa', {})!).wid).toBe('ws1');
      // the orchestrator's lanes follow the same rule
      expect(claimsOf(queuedScopeToken('job:orchestrator-lane')!)).toMatchObject({ wid: 'ws1', sub: 'job:orchestrator-lane' });
    });
  });

  it('and where it cannot sign, the job is tokenless', () => {
    mockConfig.internal.tokenSignKey = '';
    runWithJobScope({ token: accessToken, queue: 'http:POST /internal/x' }, () => {
      expect(scopeTokenForJob('vespa', {})).toBeUndefined();
      expect(queuedScopeToken('job:orchestrator-lane')).toBeUndefined();
    });
  });
});

describe('allowTokenless', () => {
  it('log: every job goes on', () => {
    expect(allowTokenless('notify', 'add')).toBe(true);
    expect(allowTokenless('notify', 'process')).toBe(true);
  });

  it('enforce: only a listed queue, or a job queued by one', () => {
    mockConfig.internal.scopeJobTokens = 'enforce';
    expect(allowTokenless('notify', 'add')).toBe(false);
    expect(allowTokenless('notify', 'process')).toBe(false);
    expect(allowTokenless('gmail-poll', 'process')).toBe(true);
    runWithJobScope({ queue: 'gmail-poll' }, () => {
      expect(allowTokenless('email-fetch', 'add')).toBe(true);
      expect(allowTokenless('email-fetch', 'process')).toBe(false);
    });
  });

  it('off while database encryption is off', () => {
    mockConfig.internal.scopeJobTokens = 'enforce';
    mockConfig.enc.enableDbEncryption = false;
    expect(allowTokenless('notify', 'add')).toBe(true);
  });
});
