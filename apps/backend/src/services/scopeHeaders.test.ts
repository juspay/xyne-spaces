// RFC 8032 test 1 seed: a fixed, published key, so tokens signed here are the same in every run.
const SEED = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
const OTHER_SEED = '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb';

const mockConfig = { internal: { tokenSigningKey: '' }, enc: { enableDbEncryption: true } };
const context: { workspaceId: string | null; userId?: string; request?: { authToken?: string } } = { workspaceId: null };

jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/database/tenant/context', () => ({
  currentWorkspaceId: () => context.workspaceId,
  getContextOrNull: () => (context.userId ? { userId: context.userId } : null),
  currentRequest: () => context.request ?? null,
}));
jest.mock('@/services/deriveScopeToken', () => ({ deriveScopeToken: jest.fn(), cachedDerivedScopeToken: jest.fn() }));

import { mintScopeToken, ScopeTokenError, SCOPE_TOKEN_HEADER } from '@/services/encryption/scopeToken';
import { ed25519KeyFromSeed, signEdJws } from '@/services/edJws';
import { runWithJobScope, runWithScopeParent } from '@/services/scopeContext';
import { cachedDerivedScopeToken, deriveScopeToken } from '@/services/deriveScopeToken';
import { scopeHeadersFor, scopeHeadersForAsync, scopeTokenFor, scopeTokenForAsync } from './scopeHeaders';

const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as Record<string, unknown>;
const conv = (id: string) => ({ kind: 'conversation', id }) as const;
const accessToken = (exp: number, workspaceId = 'ws1') =>
  signEdJws('xyne-access', { sub: 'u1', workspaceId, memberId: 'm1', exp }, ed25519KeyFromSeed(OTHER_SEED));
const nowSeconds = () => Math.floor(Date.now() / 1000);

beforeEach(() => {
  jest.clearAllMocks();
  mockConfig.internal.tokenSigningKey = SEED;
  context.workspaceId = null;
  context.userId = undefined;
  context.request = undefined;
});

describe("a request's access token", () => {
  beforeEach(() => {
    context.workspaceId = 'ws1';
    context.userId = 'u1';
  });

  it('is sent with more than a minute left', () => {
    const token = accessToken(nowSeconds() + 3600);
    context.request = { authToken: token };
    expect(scopeTokenFor({ workspaceId: 'ws1' })).toBe(token);
  });

  it('about to expire, gives way to a token signed here', () => {
    context.request = { authToken: accessToken(nowSeconds() + 30) };
    expect(claimsOf(scopeTokenFor({ workspaceId: 'ws1', parent: conv('c1') })!)).toEqual({ wid: 'ws1', sub: 'user:u1', parent: 'conversation:c1' });
    mockConfig.internal.tokenSigningKey = '';
    expect(() => scopeHeadersFor({ workspaceId: 'ws1', parent: conv('c1') })).toThrow(/cannot sign/);
  });

  it('for another workspace than the call names, gives way to signing, which checks the context', () => {
    context.request = { authToken: accessToken(nowSeconds() + 3600, 'ws2') };
    context.workspaceId = 'ws1';
    // the context is the call's workspace: signed for it
    expect(claimsOf(scopeTokenFor({ workspaceId: 'ws1', parent: conv('c1') })!)).toMatchObject({ wid: 'ws1', parent: 'conversation:c1' });
    // the call names another workspace than the context: refused
    expect(() => scopeTokenFor({ workspaceId: 'ws3', parent: conv('c1') })).toThrow(ScopeTokenError);
  });
});

describe('in a job, a call for another record than its token', () => {
  const running = () => mintScopeToken({ wid: 'ws1', oid: 'o1', sub: 'job:q', parent: conv('c1') });

  it('forwards the token for its own record, or when no record is named', () => {
    const token = running();
    expect(runWithJobScope({ token, queue: 'q' }, () => scopeTokenFor({ workspaceId: 'ws1', parent: conv('c1') }))).toBe(token);
    expect(runWithJobScope({ token, queue: 'q' }, () => scopeTokenFor({ workspaceId: 'ws1' }))).toBe(token);
  });

  it("where the key is, signs one for the record in the token's workspace, with its org and sub", () => {
    const token = running();
    const child = runWithJobScope({ token, queue: 'q' }, () => scopeTokenFor({ parent: conv('c2') }))!;
    expect(claimsOf(child)).toEqual({ wid: 'ws1', oid: 'o1', sub: 'job:q', parent: 'conversation:c2' });
    expect(() => runWithJobScope({ token, queue: 'q' }, () => scopeTokenFor({ workspaceId: 'ws2', parent: conv('c2') }))).toThrow(ScopeTokenError);
    expect(deriveScopeToken).not.toHaveBeenCalled();
  });

  it('where the key is, signs nothing from a running token another key signed', () => {
    const forged = signEdJws('enc-scope', { wid: 'ws1', sub: 'job:q', parent: 'conversation:c1' }, ed25519KeyFromSeed(OTHER_SEED));
    expect(() => runWithJobScope({ token: forged, queue: 'q' }, () => scopeTokenFor({ parent: conv('c2') }))).toThrow(/does not verify/);
  });

  it('in a worker, has the backend derive it (async), or takes one already derived (sync)', async () => {
    const token = running();
    mockConfig.internal.tokenSigningKey = '';
    jest.mocked(deriveScopeToken).mockResolvedValue('derived');
    await expect(runWithJobScope({ token, queue: 'q' }, () => scopeHeadersForAsync({ parent: conv('c2') }))).resolves.toEqual({ [SCOPE_TOKEN_HEADER]: 'derived' });
    expect(deriveScopeToken).toHaveBeenCalledWith(token, conv('c2'));
    expect(() => runWithJobScope({ token, queue: 'q' }, () => scopeTokenFor({ parent: conv('c3') }))).toThrow(/scopeTokenForAsync/);
    jest.mocked(cachedDerivedScopeToken).mockReturnValueOnce('cached');
    expect(runWithJobScope({ token, queue: 'q' }, () => scopeTokenFor({ parent: conv('c3') }))).toBe('cached');
    // its own record needs nothing derived
    await expect(runWithJobScope({ token, queue: 'q' }, () => scopeTokenForAsync({ parent: conv('c1') }))).resolves.toBe(token);
    expect(deriveScopeToken).toHaveBeenCalledTimes(1);
  });

  it("forwards an internal hop's access token as is: it names no record", () => {
    const access = accessToken(nowSeconds() + 3600);
    expect(runWithJobScope({ token: access, queue: 'http' }, () => scopeTokenFor({ workspaceId: 'ws1', parent: conv('c2') }))).toBe(access);
  });
});

describe('a call that bars user tokens (noUserToken)', () => {
  beforeEach(() => {
    context.workspaceId = 'ws1';
    context.userId = 'u1';
    context.request = { authToken: accessToken(nowSeconds() + 3600) };
  });

  it("in a request, is signed for the record it names, or the scope's, instead of sending the request's token", () => {
    expect(claimsOf(scopeTokenFor({ workspaceId: 'ws1', parent: conv('c1'), noUserToken: true })!)).toEqual({ wid: 'ws1', sub: 'user:u1', parent: 'conversation:c1' });
    const scoped = runWithScopeParent(conv('c2'), () => scopeTokenFor({ workspaceId: 'ws1', noUserToken: true }))!;
    expect(claimsOf(scoped)).toMatchObject({ wid: 'ws1', parent: 'conversation:c2' });
  });

  it("with no record to name, or nothing to sign with, sends the request's token as before", () => {
    const token = context.request!.authToken;
    expect(scopeTokenFor({ workspaceId: 'ws1', noUserToken: true })).toBe(token);
    mockConfig.internal.tokenSigningKey = '';
    expect(scopeTokenFor({ workspaceId: 'ws1', parent: conv('c1'), noUserToken: true })).toBe(token);
  });

  it("in a job, forwards the job's scope token, but signs instead of forwarding an internal hop's access token", () => {
    context.request = undefined;
    const job = mintScopeToken({ wid: 'ws1', sub: 'job:q', parent: conv('c1') });
    expect(runWithJobScope({ token: job, queue: 'q', parent: conv('c1') }, () => scopeTokenFor({ workspaceId: 'ws1', noUserToken: true }))).toBe(job);
    const access = accessToken(nowSeconds() + 3600);
    const signed = runWithJobScope({ token: access, queue: 'http', parent: conv('c1') }, () => scopeTokenFor({ workspaceId: 'ws1', noUserToken: true }))!;
    expect(claimsOf(signed)).toEqual({ wid: 'ws1', sub: 'user:u1', parent: 'conversation:c1' });
    // without the option, the hop's token goes as is
    expect(runWithJobScope({ token: access, queue: 'http', parent: conv('c1') }, () => scopeTokenFor({ workspaceId: 'ws1' }))).toBe(access);
  });
});

describe('a token signed here', () => {
  it('names the record the call passes, else the running job\'s, and never a whole workspace or org', () => {
    context.workspaceId = 'ws1';
    expect(claimsOf(scopeTokenFor({ workspaceId: 'ws1', explicit: true, parent: conv('c1') })!)).toEqual({ wid: 'ws1', sub: 'service', parent: 'conversation:c1' });
    expect(() => scopeTokenFor({ workspaceId: 'ws1', explicit: true })).toThrow(/pass target.parent/);
    expect(() => scopeTokenFor({ workspaceId: 'ws1' })).toThrow(/pass target.parent/);
  });

  it('is never made for a call that names only an org', () => {
    expect(scopeTokenFor({ orgId: 'o1' })).toBeUndefined();
    expect(scopeTokenFor({ orgId: 'o1', parent: conv('c1') })).toBeUndefined();
    expect(() => scopeHeadersFor({ orgId: 'o1' })).toThrow(/No scope token/);
  });
});

describe('a call for no workspace and no user (noScope)', () => {
  it('sends no scope token, whatever there is to send or sign', async () => {
    expect(scopeTokenFor({ noScope: true })).toBeUndefined();
    expect(scopeHeadersFor({ noScope: true })).toEqual({});
    context.workspaceId = 'ws1';
    context.userId = 'u1';
    context.request = { authToken: accessToken(nowSeconds() + 3600) };
    expect(scopeHeadersFor({ noScope: true, parent: conv('c1') })).toEqual({});
    const job = mintScopeToken({ wid: 'ws1', sub: 'job:q', parent: conv('c1') });
    await expect(runWithJobScope({ token: job, queue: 'q', parent: conv('c1') }, () => scopeHeadersForAsync({ noScope: true }))).resolves.toEqual({});
    expect(deriveScopeToken).not.toHaveBeenCalled();
  });
});
