import { createPublicKey, verify } from 'node:crypto';

// RFC 8032 test 1 seed: the encryption service's scope_token tests verify with its public half.
const SEED = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
const PUBLIC = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a';

const mockConfig = { internal: { tokenSignKey: '' } };
const context: { workspaceId: string | null; userId?: string; request?: { authToken?: string } } = { workspaceId: null };

jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/database/tenant/context', () => ({
  currentWorkspaceId: () => context.workspaceId,
  getContextOrNull: () => (context.userId ? { userId: context.userId } : null),
  currentRequest: () => context.request ?? null,
}));

import { canMintScopeTokens, mintScopeToken, SCOPE_TOKEN_HEADER, scopeTokenWorkspace, ScopeTokenError } from './scopeToken';
import { runWithJobScope } from '@/services/scopeContext';
import { callScopeToken, JOB_NAME_HEADER, scopeHeadersFor, scopeTokenFor } from '@/services/scopeHeaders';
import { ed25519KeyFromSeed, signEdJws } from '@/services/edJws';

const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(PUBLIC, 'hex')]), format: 'der', type: 'spki' });

function open(token: string) {
  const [header, payload, signature] = token.split('.');
  const valid = verify(null, Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(signature, 'base64url'));
  return { valid, header: JSON.parse(Buffer.from(header, 'base64url').toString()), claims: JSON.parse(Buffer.from(payload, 'base64url').toString()) };
}

beforeEach(() => {
  mockConfig.internal.tokenSignKey = SEED;
  context.workspaceId = null;
  context.userId = undefined;
  context.request = undefined;
});

describe('mintScopeToken', () => {
  it('signs a token the public key verifies, usable from a minute before to fifteen after the run time', () => {
    const now = 1_800_000_000_000;
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:notify', ids: ['n1'], job: { kind: 'canvas', id: 'c1' }, runAt: now + 3_600_000 }, now);
    const { valid, header, claims } = open(token);
    expect(valid).toBe(true);
    expect(header).toEqual({ alg: 'EdDSA', typ: 'enc-scope' });
    expect(claims).toEqual({ sub: 'job:notify', wid: 'ws1', ids: ['n1'], job: 'canvas:c1', nbf: 1_800_003_540, exp: 1_800_004_500 });
    expect(scopeTokenWorkspace(token)).toBe('ws1');
  });

  it('needs the key and a workspace or org', () => {
    expect(() => mintScopeToken({ sub: 'x' })).toThrow(ScopeTokenError);
    mockConfig.internal.tokenSignKey = '';
    expect(canMintScopeTokens()).toBe(false);
    expect(() => mintScopeToken({ wid: 'ws1', sub: 'x' })).toThrow(ScopeTokenError);
  });
});

describe('scopeHeadersFor', () => {
  it('where the key is: the context workspace, never another one the call names', () => {
    context.workspaceId = 'ws1';
    context.userId = 'u1';
    expect(open(scopeHeadersFor({ workspaceId: 'ws1' })[SCOPE_TOKEN_HEADER]).claims).toMatchObject({ wid: 'ws1', sub: 'user:u1' });
    expect(() => scopeHeadersFor({ workspaceId: 'ws2' })).toThrow(ScopeTokenError);
    // provisioning names the workspace it makes keys for
    expect(open(scopeHeadersFor({ workspaceId: 'ws2', orgId: 'o1', explicit: true })[SCOPE_TOKEN_HEADER]).claims).toMatchObject({ wid: 'ws2', oid: 'o1' });
  });

  it('with no context, the workspace the call names', () => {
    expect(open(scopeHeadersFor({ workspaceId: 'ws3' })[SCOPE_TOKEN_HEADER]).claims).toMatchObject({ wid: 'ws3', sub: 'service' });
    expect(() => scopeHeadersFor({})).toThrow(ScopeTokenError);
  });

  it('in a job or an internal hop, the backend passes the token it carries on, and signs only org-wide and provisioning calls', () => {
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:q' });
    context.workspaceId = 'ws1';
    expect(runWithJobScope({ token, queue: 'q' }, () => scopeHeadersFor({ workspaceId: 'ws1' }))).toEqual({ [SCOPE_TOKEN_HEADER]: token });
    expect(() => runWithJobScope({ token, queue: 'q' }, () => scopeHeadersFor({ workspaceId: 'ws2' }))).toThrow(ScopeTokenError);
    const org = runWithJobScope({ token, queue: 'q' }, () => scopeHeadersFor({ orgId: 'o1' }))[SCOPE_TOKEN_HEADER];
    expect(org).not.toBe(token);
    expect(open(org).claims).toMatchObject({ oid: 'o1' });
  });

  it('in a worker: the job token, or the job name for a job with none', () => {
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:q' });
    mockConfig.internal.tokenSignKey = '';
    expect(runWithJobScope({ token, queue: 'q' }, () => scopeHeadersFor({ workspaceId: 'ws1' }))).toEqual({ [SCOPE_TOKEN_HEADER]: token });
    expect(() => runWithJobScope({ token, queue: 'q' }, () => scopeHeadersFor({ workspaceId: 'ws2' }))).toThrow(ScopeTokenError);
    expect(runWithJobScope({ queue: 'cron' }, () => scopeHeadersFor({ workspaceId: 'ws1' }))).toEqual({ [JOB_NAME_HEADER]: 'cron' });
    expect(scopeHeadersFor({ workspaceId: 'ws1' })).toEqual({ [JOB_NAME_HEADER]: 'no-job' });
  });
});

describe('scopeTokenFor in a user request', () => {
  // The user's access token as the login set it on the request (another key: the scope key must not sign it).
  const accessToken = signEdJws('xyne-access', { sub: 'u1', workspaceId: 'ws1', memberId: 'm1', wsa: 'wa1', exp: 9_999_999_999 }, ed25519KeyFromSeed('4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb'));

  beforeEach(() => {
    context.request = { authToken: accessToken };
    context.workspaceId = 'ws1';
    context.userId = 'u1';
  });

  it("sends the request's own access token, and signs nothing", () => {
    mockConfig.internal.tokenSignKey = '';
    expect(scopeTokenFor({ workspaceId: 'ws1' })).toBe(accessToken);
    expect(scopeTokenFor({})).toBe(accessToken);
    expect(scopeHeadersFor({ workspaceId: 'ws1' })).toEqual({ 'x-scope-token': accessToken });
    expect(SCOPE_TOKEN_HEADER).toBe('x-scope-token');
  });

  it('signs a scope token for provisioning (explicit) and org-wide calls', () => {
    const provisioning = scopeTokenFor({ workspaceId: 'ws2', orgId: 'o1', explicit: true })!;
    expect(open(provisioning)).toMatchObject({ valid: true, header: { typ: 'enc-scope' }, claims: { wid: 'ws2', oid: 'o1', sub: 'user:u1' } });
    expect(open(scopeTokenFor({ orgId: 'o1' })!).claims).toMatchObject({ oid: 'o1' });
  });

  it('signs a scope token naming the login for another workspace login (wsa), in the context workspace', () => {
    const { valid, claims } = open(scopeTokenFor({ workspaceAccessId: 'wa2' })!);
    expect(valid).toBe(true);
    expect(claims).toMatchObject({ wid: 'ws1', wsa: 'wa2', sub: 'user:u1' });
    expect(open(scopeTokenFor({ workspaceId: 'ws1', workspaceAccessId: 'wa2' })!).claims).toMatchObject({ wid: 'ws1', wsa: 'wa2' });
  });

  it("throws for another workspace than the request's token names", () => {
    expect(() => scopeTokenFor({ workspaceId: 'ws2' })).toThrow(ScopeTokenError);
    context.workspaceId = null;
    expect(() => scopeTokenFor({ workspaceId: 'ws2' })).toThrow(ScopeTokenError);
  });

  it('a forwarded token comes first, of either kind; one for another workspace throws', () => {
    const job = mintScopeToken({ wid: 'ws1', sub: 'job:q' });
    expect(runWithJobScope({ token: job, queue: 'q' }, () => scopeTokenFor({ workspaceId: 'ws1' }))).toBe(job);
    context.request = undefined;
    expect(runWithJobScope({ token: accessToken, queue: 'http' }, () => scopeTokenFor({ workspaceId: 'ws1' }))).toBe(accessToken);
    expect(() => runWithJobScope({ token: accessToken, queue: 'http' }, () => scopeTokenFor({ workspaceId: 'ws2' }))).toThrow(ScopeTokenError);
    expect(scopeTokenWorkspace(accessToken)).toBe('ws1');
  });

  it('with no request user, signs one as before', () => {
    context.request = {};
    expect(open(scopeTokenFor({ workspaceId: 'ws1' })!).claims).toMatchObject({ wid: 'ws1', sub: 'user:u1' });
  });
});

describe('callScopeToken', () => {
  it("is limited to the call, in the call's workspace, for the transcription agent", () => {
    const { valid, claims } = open(callScopeToken('ws1', 'room-1'));
    expect(valid).toBe(true);
    expect(claims).toMatchObject({ wid: 'ws1', sub: 'job:transcription-agent', job: 'call:room-1' });
    expect(claims.exp - claims.nbf).toBe(16 * 60);
    context.workspaceId = 'ws1';
    expect(open(callScopeToken('ws1', 'room-1')).claims.wid).toBe('ws1');
  });

  it('throws in another workspace, and where this process cannot sign', () => {
    context.workspaceId = 'ws2';
    expect(() => callScopeToken('ws1', 'room-1')).toThrow(ScopeTokenError);
    context.workspaceId = null;
    mockConfig.internal.tokenSignKey = '';
    expect(() => callScopeToken('ws1', 'room-1')).toThrow(ScopeTokenError);
  });
});
