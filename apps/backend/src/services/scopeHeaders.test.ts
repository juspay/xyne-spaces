// RFC 8032 test 1 seed: a fixed, published key, so tokens signed here are the same in every run.
const SEED = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
const OTHER_SEED = '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb';

const mockConfig = { internal: { scopeTokenSigningKey: '', scopeTokenEnforce: false }, enc: { enableDbEncryption: true }, otel: { serviceName: 'test' } };
const context: { workspaceId: string | null; userId?: string; request?: { authToken?: string } } = { workspaceId: null };

jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/database/tenant/context', () => ({
  currentWorkspaceId: () => context.workspaceId,
  getContextOrNull: () => (context.userId ? { userId: context.userId } : null),
  currentRequest: () => context.request ?? null,
}));

import { mintScopeToken, ScopeTokenError, SCOPE_TOKEN_HEADER } from '@/services/encryption/scopeToken';
import { ed25519KeyFromSeed, signEdJws } from '@/services/edJws';
import { runWithJobScope } from '@/services/scopeContext';
import { callScopeToken, scopeHeadersFor, scopeTokenFor } from './scopeHeaders';

const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as Record<string, unknown>;
const accessToken = (exp: number, workspaceId = 'ws1') =>
  signEdJws('xyne-access', { sub: 'u1', workspaceId, memberId: 'm1', exp }, ed25519KeyFromSeed(OTHER_SEED));
const nowSeconds = () => Math.floor(Date.now() / 1000);

beforeEach(() => {
  jest.clearAllMocks();
  mockConfig.internal.scopeTokenSigningKey = SEED;
  mockConfig.internal.scopeTokenEnforce = false;
  context.workspaceId = null;
  context.userId = undefined;
  context.request = undefined;
});

describe("in a request", () => {
  beforeEach(() => {
    context.workspaceId = 'ws1';
    context.userId = 'u1';
    context.request = { authToken: accessToken(nowSeconds() + 3600) };
  });

  it("mints a scope token for the user, and never sends the request's access token", () => {
    const token = scopeTokenFor({ workspaceId: 'ws1' })!;
    expect(token).not.toBe(context.request!.authToken);
    expect(claimsOf(token)).toMatchObject({ wid: 'ws1', sub: 'user:u1' });
    expect(scopeHeadersFor({ workspaceId: 'ws1' })).toEqual({ [SCOPE_TOKEN_HEADER]: expect.any(String) });
  });

  it('sends no token where nothing can be minted, with SCOPE_TOKEN_ENFORCE off', () => {
    mockConfig.internal.scopeTokenSigningKey = '';
    expect(scopeTokenFor({ workspaceId: 'ws1' })).toBeUndefined();
  });

  it('sends no token for another workspace than the context', () => {
    expect(scopeTokenFor({ workspaceId: 'ws3' })).toBeUndefined();
  });
});

describe('in a job', () => {
  const running = () => mintScopeToken({ wid: 'ws1', oid: 'o1', sub: 'job:q' });

  it("forwards the token for the job's own workspace, or when no workspace is named", () => {
    const token = running();
    expect(runWithJobScope({ token, queue: 'q' }, () => scopeTokenFor({ workspaceId: 'ws1' }))).toBe(token);
    expect(runWithJobScope({ token, queue: 'q' }, () => scopeTokenFor({}))).toBe(token);
  });

  it('sends no token for another workspace than its token, with SCOPE_TOKEN_ENFORCE off', () => {
    const token = running();
    expect(runWithJobScope({ token, queue: 'q' }, () => scopeTokenFor({ workspaceId: 'ws2' }))).toBeUndefined();
    expect(runWithJobScope({ token, queue: 'q' }, () => scopeHeadersFor({ workspaceId: 'ws2' }))).toEqual({});
  });

  it('throws for another workspace than its token, with SCOPE_TOKEN_ENFORCE on', () => {
    mockConfig.internal.scopeTokenEnforce = true;
    const token = running();
    expect(() => runWithJobScope({ token, queue: 'q' }, () => scopeTokenFor({ workspaceId: 'ws2' }))).toThrow(ScopeTokenError);
    expect(() => runWithJobScope({ token, queue: 'q' }, () => scopeHeadersFor({ workspaceId: 'ws2' }))).toThrow(ScopeTokenError);
  });

  it('signs instead of forwarding for provisioning, an org-only call or a workspace login', () => {
    const token = running();
    context.workspaceId = 'ws1';
    const signed = runWithJobScope({ token, queue: 'q' }, () => scopeTokenFor({ workspaceId: 'ws1', explicit: true }))!;
    expect(signed).not.toBe(token);
    expect(claimsOf(signed)).toMatchObject({ wid: 'ws1', sub: 'service' });
  });
});

describe('a call with no token to send', () => {
  it('goes with no header where nothing can be signed, with SCOPE_TOKEN_ENFORCE off', () => {
    mockConfig.internal.scopeTokenSigningKey = '';
    context.workspaceId = 'ws1';
    expect(scopeTokenFor({ workspaceId: 'ws1' })).toBeUndefined();
    expect(scopeHeadersFor({ workspaceId: 'ws1' })).toEqual({});
    expect(runWithJobScope({ queue: 'cron' }, () => scopeHeadersFor({ workspaceId: 'ws1' }))).toEqual({});
  });

  it('goes with no header for a call that names no workspace and has no context', () => {
    expect(scopeHeadersFor({})).toEqual({});
    expect(scopeHeadersFor({ orgId: 'o1' })).toEqual({});
  });

  it('goes with no header for another workspace than the context, with SCOPE_TOKEN_ENFORCE off', () => {
    context.workspaceId = 'ws1';
    expect(scopeTokenFor({ workspaceId: 'ws2' })).toBeUndefined();
    expect(scopeHeadersFor({ workspaceId: 'ws2' })).toEqual({});
  });

  it('throws with SCOPE_TOKEN_ENFORCE on', () => {
    mockConfig.internal.scopeTokenEnforce = true;
    context.workspaceId = 'ws1';
    expect(() => scopeTokenFor({ workspaceId: 'ws2' })).toThrow(ScopeTokenError);
    expect(() => scopeHeadersFor({ workspaceId: 'ws2' })).toThrow(ScopeTokenError);
    context.workspaceId = null;
    expect(() => scopeHeadersFor({ orgId: 'o1' })).toThrow(/No scope token/);
    mockConfig.internal.scopeTokenSigningKey = '';
    context.workspaceId = 'ws1';
    expect(() => scopeHeadersFor({ workspaceId: 'ws1' })).toThrow(ScopeTokenError);
    expect(() => runWithJobScope({ queue: 'cron' }, () => scopeHeadersFor({ workspaceId: 'ws1' }))).toThrow(ScopeTokenError);
  });
});

describe('a token signed here', () => {
  it("is for the context's workspace, with the user as sub, or `service` with none", () => {
    context.workspaceId = 'ws1';
    expect(claimsOf(scopeTokenFor({ workspaceId: 'ws1', explicit: true })!)).toMatchObject({ wid: 'ws1', sub: 'service' });
    context.userId = 'u1';
    expect(claimsOf(scopeTokenFor({ workspaceId: 'ws1' })!)).toMatchObject({ wid: 'ws1', sub: 'user:u1' });
  });

  it('expires', () => {
    context.workspaceId = 'ws1';
    const { iat, exp } = claimsOf(scopeTokenFor({ workspaceId: 'ws1' })!) as { iat: number; exp: number };
    expect(exp - iat).toBe(30 * 24 * 60 * 60);
  });

  it('is made for a call that names only an org when there is a workspace context, and not otherwise', () => {
    expect(scopeTokenFor({ orgId: 'o1' })).toBeUndefined();
    context.workspaceId = 'ws1';
    expect(claimsOf(scopeTokenFor({ orgId: 'o1' })!)).toMatchObject({ wid: 'ws1', oid: 'o1' });
  });
});

describe('a call for no workspace and no user (noScope)', () => {
  it('sends no scope token, whatever there is to send or sign, and never throws', () => {
    mockConfig.internal.scopeTokenEnforce = true;
    expect(scopeTokenFor({ noScope: true })).toBeUndefined();
    expect(scopeHeadersFor({ noScope: true })).toEqual({});
    context.workspaceId = 'ws1';
    context.userId = 'u1';
    context.request = { authToken: accessToken(nowSeconds() + 3600) };
    expect(scopeHeadersFor({ noScope: true })).toEqual({});
    const job = mintScopeToken({ wid: 'ws1', sub: 'job:q' });
    expect(runWithJobScope({ token: job, queue: 'q' }, () => scopeHeadersFor({ noScope: true }))).toEqual({});
  });
});

describe('callScopeToken', () => {
  it("is a token for the call's workspace", () => {
    expect(claimsOf(callScopeToken('ws1')!)).toMatchObject({ wid: 'ws1', sub: 'job:transcription-agent' });
    context.workspaceId = 'ws1';
    expect(claimsOf(callScopeToken('ws1')!)).toMatchObject({ wid: 'ws1' });
  });

  it("is undefined for another workspace than the context's, or where nothing can be signed", () => {
    context.workspaceId = 'ws2';
    expect(callScopeToken('ws1')).toBeUndefined();
    context.workspaceId = null;
    mockConfig.internal.scopeTokenSigningKey = '';
    expect(callScopeToken('ws1')).toBeUndefined();
  });

  it('throws in those cases with SCOPE_TOKEN_ENFORCE on', () => {
    mockConfig.internal.scopeTokenEnforce = true;
    context.workspaceId = 'ws2';
    expect(() => callScopeToken('ws1')).toThrow(ScopeTokenError);
    mockConfig.internal.scopeTokenSigningKey = '';
    expect(() => callScopeToken('ws1')).toThrow(ScopeTokenError);
  });
});
