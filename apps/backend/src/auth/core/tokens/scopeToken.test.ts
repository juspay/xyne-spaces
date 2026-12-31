import { createPublicKey, verify } from 'node:crypto';

// RFC 8032 test 1 seed: a fixed, published key, so tokens signed here are the same in every run.
const SEED = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
const PUBLIC = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a';

const mockConfig = { internal: { scopeTokenSigningKey: '', scopeTokenEnforce: false }, enc: { enableDbEncryption: true }, otel: { serviceName: 'test' } };
const context: { workspaceId: string | null; userId?: string; request?: { authToken?: string } } = { workspaceId: null };

jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/database/tenant/context', () => ({
  currentWorkspaceId: () => context.workspaceId,
  getContextOrNull: () => (context.userId ? { userId: context.userId } : null),
  currentRequest: () => context.request ?? null,
}));

import {
  canMintScopeTokens,
  mintScopeToken,
  SCOPE_TOKEN_HEADER,
  SCOPE_TOKEN_TTL_SECONDS,
  scopeTokenOrg,
  scopeTokenWorkspace,
  ScopeTokenError,
  verifyScopeToken,
} from '@/auth/core/tokens/scopeToken';
import { runWithJobScope } from '@/services/scopeContext';
import { callScopeToken, scopeHeadersFor, scopeTokenFor } from '@/services/scopeHeaders';
import * as scopeHeaders from '@/services/scopeHeaders';
import { ed25519KeyFromSeed, signEdJws } from '@/auth/core/tokens/edJws';

const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(PUBLIC, 'hex')]), format: 'der', type: 'spki' });

function open(token: string) {
  const [header, payload, signature] = token.split('.');
  const valid = verify(null, Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(signature, 'base64url'));
  return { valid, header: JSON.parse(Buffer.from(header, 'base64url').toString()), claims: JSON.parse(Buffer.from(payload, 'base64url').toString()) };
}

const now = () => Math.floor(Date.now() / 1000);

beforeEach(() => {
  mockConfig.internal.scopeTokenSigningKey = SEED;
  mockConfig.internal.scopeTokenEnforce = false;
  mockConfig.enc.enableDbEncryption = true;
  context.workspaceId = null;
  context.userId = undefined;
  context.request = undefined;
});

describe('mintScopeToken', () => {
  it('signs a token the public key verifies, which expires after the token lifetime', () => {
    const before = now();
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:notify' });
    const { valid, header, claims } = open(token);
    expect(valid).toBe(true);
    expect(header).toEqual({ alg: 'EdDSA', typ: 'enc-scope' });
    expect(claims).toEqual({ sub: 'job:notify', wid: 'ws1', iat: expect.any(Number), exp: expect.any(Number) });
    expect(claims.iat).toBeGreaterThanOrEqual(before);
    expect(claims.iat).toBeLessThanOrEqual(now());
    expect(claims.exp - claims.iat).toBe(30 * 24 * 60 * 60);
    expect(SCOPE_TOKEN_TTL_SECONDS).toBe(30 * 24 * 60 * 60);
    expect(scopeTokenWorkspace(token)).toBe('ws1');
  });

  it('names the org of its workspace when given one', () => {
    const token = mintScopeToken({ wid: 'ws1', oid: 'o1', sub: 'job:report' });
    expect(open(token).claims).toMatchObject({ sub: 'job:report', wid: 'ws1', oid: 'o1' });
    expect(scopeTokenOrg(token)).toBe('o1');
    expect(scopeTokenOrg(mintScopeToken({ wid: 'ws1', sub: 'x' }))).toBeUndefined();
  });

  it('needs the key and a workspace', () => {
    expect(() => mintScopeToken({ sub: 'x' })).toThrow(ScopeTokenError);
    expect(() => mintScopeToken({ oid: 'o1', sub: 'x' })).toThrow(/needs a workspace/);
    mockConfig.internal.scopeTokenSigningKey = '';
    expect(canMintScopeTokens()).toBe(false);
    expect(() => mintScopeToken({ wid: 'ws1', sub: 'x' })).toThrow(ScopeTokenError);
  });
});

describe('verifyScopeToken', () => {
  const key = () => ed25519KeyFromSeed(SEED);

  it('accepts only unexpired scope tokens this key signed', () => {
    const token = mintScopeToken({ wid: 'ws1', oid: 'o1', sub: 'job:q' });
    expect(verifyScopeToken(token)).toEqual({ wid: 'ws1', oid: 'o1', sub: 'job:q', iat: expect.any(Number), exp: expect.any(Number) });
    const otherKey = ed25519KeyFromSeed('4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb');
    const live = { wid: 'ws1', sub: 'x', iat: now(), exp: now() + 60 };
    expect(verifyScopeToken(signEdJws('enc-scope', live, key()))).not.toBeNull();
    expect(verifyScopeToken(signEdJws('enc-scope', live, otherKey))).toBeNull();
    expect(verifyScopeToken(signEdJws('xyne-access', { ...live, sub: 'u1' }, key()))).toBeNull();
  });

  it('rejects a token that has expired, or has no expiry or issue time', () => {
    expect(verifyScopeToken(signEdJws('enc-scope', { wid: 'ws1', sub: 'x', iat: now() - 100, exp: now() - 1 }, key()))).toBeNull();
    expect(verifyScopeToken(signEdJws('enc-scope', { wid: 'ws1', sub: 'x', iat: now() }, key()))).toBeNull();
    expect(verifyScopeToken(signEdJws('enc-scope', { wid: 'ws1', sub: 'x', exp: now() + 60 }, key()))).toBeNull();
    expect(verifyScopeToken(signEdJws('enc-scope', { wid: 'ws1', sub: 'x' }, key()))).toBeNull();
    expect(verifyScopeToken(signEdJws('enc-scope', { wid: 'ws1', sub: 'x', iat: now(), exp: String(now() + 60) }, key()))).toBeNull();
  });

  it('accepts a token until its expiry', () => {
    jest.useFakeTimers({ now: Date.now() });
    try {
      const token = mintScopeToken({ wid: 'ws1', sub: 'x' });
      jest.setSystemTime(Date.now() + (SCOPE_TOKEN_TTL_SECONDS - 5) * 1000);
      expect(verifyScopeToken(token)).not.toBeNull();
      jest.setSystemTime(Date.now() + 10 * 1000);
      expect(verifyScopeToken(token)).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('scopeHeadersFor', () => {
  it('where the key is: the context workspace, never another one the call names', () => {
    context.workspaceId = 'ws1';
    context.userId = 'u1';
    expect(open(scopeHeadersFor({ workspaceId: 'ws1' })[SCOPE_TOKEN_HEADER]).claims).toMatchObject({ wid: 'ws1', sub: 'user:u1' });
    expect(scopeHeadersFor({ workspaceId: 'ws2' })).toEqual({});
    // provisioning names the workspace it is for, whatever the context
    expect(open(scopeHeadersFor({ workspaceId: 'ws2', orgId: 'o1', explicit: true })[SCOPE_TOKEN_HEADER]).claims).toMatchObject({ wid: 'ws2', oid: 'o1' });
    expect(open(scopeHeadersFor({ orgId: 'o1' })[SCOPE_TOKEN_HEADER]).claims).toMatchObject({ wid: 'ws1', oid: 'o1' });
    // a call that names only an org, with no workspace context, has nothing to sign
    context.workspaceId = null;
    expect(scopeHeadersFor({ orgId: 'o1' })).toEqual({});
  });

  it('signs for a workspace login in the context workspace', () => {
    context.workspaceId = 'ws1';
    expect(open(scopeHeadersFor({ workspaceAccessId: 'wa1' })[SCOPE_TOKEN_HEADER]).claims).toMatchObject({ wid: 'ws1', wsa: 'wa1' });
  });

  it('with no context, the workspace the call names', () => {
    expect(open(scopeHeadersFor({ workspaceId: 'ws3' })[SCOPE_TOKEN_HEADER]).claims).toMatchObject({ wid: 'ws3', sub: 'service' });
    expect(scopeHeadersFor({})).toEqual({});
  });

  it('in a job or an internal hop, the backend passes the token it carries on, and signs only org-wide and provisioning calls', () => {
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:q' });
    context.workspaceId = 'ws1';
    expect(runWithJobScope({ token, queue: 'q' }, () => scopeHeadersFor({ workspaceId: 'ws1' }))).toEqual({ [SCOPE_TOKEN_HEADER]: token });
    expect(runWithJobScope({ token, queue: 'q' }, () => scopeHeadersFor({ workspaceId: 'ws2' }))).toEqual({});
    const org = runWithJobScope({ token, queue: 'q' }, () => scopeHeadersFor({ orgId: 'o1' }))[SCOPE_TOKEN_HEADER];
    expect(org).not.toBe(token);
    expect(open(org).claims).toMatchObject({ oid: 'o1' });
  });

  it('in a worker: the job token; a job with none sends none', () => {
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:q' });
    mockConfig.internal.scopeTokenSigningKey = '';
    expect(runWithJobScope({ token, queue: 'q' }, () => scopeHeadersFor({ workspaceId: 'ws1' }))).toEqual({ [SCOPE_TOKEN_HEADER]: token });
    expect(runWithJobScope({ token, queue: 'q' }, () => scopeHeadersFor({ workspaceId: 'ws2' }))).toEqual({});
    expect(runWithJobScope({ queue: 'cron' }, () => scopeHeadersFor({ workspaceId: 'ws1' }))).toEqual({});
    expect(scopeHeadersFor({ workspaceId: 'ws1' })).toEqual({});
    expect(scopeHeaders).not.toHaveProperty('JOB_NAME_HEADER');
    expect(scopeHeaders).not.toHaveProperty('queuedScopeToken');
  });

  it('with SCOPE_TOKEN_ENFORCE on, a call with no token or for another workspace throws', () => {
    mockConfig.internal.scopeTokenEnforce = true;
    context.workspaceId = 'ws1';
    expect(() => scopeHeadersFor({ workspaceId: 'ws2' })).toThrow(ScopeTokenError);
    context.workspaceId = null;
    expect(() => scopeHeadersFor({ orgId: 'o1' })).toThrow(ScopeTokenError);
    mockConfig.internal.scopeTokenSigningKey = '';
    expect(() => runWithJobScope({ queue: 'cron' }, () => scopeHeadersFor({ workspaceId: 'ws1' }))).toThrow(ScopeTokenError);
    expect(() => scopeHeadersFor({ workspaceId: 'ws1' })).toThrow(ScopeTokenError);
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
    mockConfig.internal.scopeTokenSigningKey = '';
    expect(scopeTokenFor({ workspaceId: 'ws1' })).toBe(accessToken);
    expect(scopeTokenFor({})).toBe(accessToken);
    expect(scopeHeadersFor({ workspaceId: 'ws1' })).toEqual({ 'x-scope-token': accessToken });
    expect(SCOPE_TOKEN_HEADER).toBe('x-scope-token');
  });

  it('signs a scope token for provisioning (explicit) and for an org-wide call', () => {
    const provisioning = scopeTokenFor({ workspaceId: 'ws2', orgId: 'o1', explicit: true })!;
    expect(open(provisioning)).toMatchObject({ valid: true, header: { typ: 'enc-scope' }, claims: { wid: 'ws2', oid: 'o1', sub: 'user:u1' } });
    expect(open(scopeTokenFor({ orgId: 'o1' })!).claims).toMatchObject({ wid: 'ws1', oid: 'o1' });
  });

  it('signs a scope token naming the login for another workspace login (wsa), in the context workspace', () => {
    const { valid, claims } = open(scopeTokenFor({ workspaceAccessId: 'wa2' })!);
    expect(valid).toBe(true);
    expect(claims).toMatchObject({ wid: 'ws1', wsa: 'wa2', sub: 'user:u1' });
    expect(open(scopeTokenFor({ workspaceId: 'ws1', workspaceAccessId: 'wa2' })!).claims).toMatchObject({ wid: 'ws1', wsa: 'wa2' });
  });

  it("sends no token for another workspace than the request's", () => {
    expect(scopeTokenFor({ workspaceId: 'ws2' })).toBeUndefined();
  });

  it("throws for another workspace than the request's with SCOPE_TOKEN_ENFORCE on", () => {
    mockConfig.internal.scopeTokenEnforce = true;
    expect(() => scopeTokenFor({ workspaceId: 'ws2' })).toThrow(ScopeTokenError);
  });

  it('a forwarded token comes first, of either kind; one for another workspace sends none', () => {
    const job = mintScopeToken({ wid: 'ws1', sub: 'job:q' });
    expect(runWithJobScope({ token: job, queue: 'q' }, () => scopeTokenFor({ workspaceId: 'ws1' }))).toBe(job);
    context.request = undefined;
    expect(runWithJobScope({ token: accessToken, queue: 'http' }, () => scopeTokenFor({ workspaceId: 'ws1' }))).toBe(accessToken);
    expect(runWithJobScope({ token: accessToken, queue: 'http' }, () => scopeTokenFor({ workspaceId: 'ws2' }))).toBeUndefined();
    mockConfig.internal.scopeTokenEnforce = true;
    expect(() => runWithJobScope({ token: accessToken, queue: 'http' }, () => scopeTokenFor({ workspaceId: 'ws2' }))).toThrow(ScopeTokenError);
    expect(scopeTokenWorkspace(accessToken)).toBe('ws1');
  });

  it('with no request user, signs one', () => {
    context.request = {};
    expect(open(scopeTokenFor({ workspaceId: 'ws1' })!).claims).toMatchObject({ wid: 'ws1', sub: 'user:u1' });
  });
});

describe('callScopeToken', () => {
  it("is for the call's workspace, for the transcription agent, and expires", () => {
    const { valid, claims } = open(callScopeToken('ws1')!);
    expect(valid).toBe(true);
    expect(claims).toEqual({ wid: 'ws1', sub: 'job:transcription-agent', iat: expect.any(Number), exp: claims.iat + SCOPE_TOKEN_TTL_SECONDS });
    context.workspaceId = 'ws1';
    expect(open(callScopeToken('ws1')!).claims.wid).toBe('ws1');
  });

  it('is undefined in another workspace, and where this process cannot sign', () => {
    context.workspaceId = 'ws2';
    expect(callScopeToken('ws1')).toBeUndefined();
    context.workspaceId = null;
    mockConfig.internal.scopeTokenSigningKey = '';
    expect(callScopeToken('ws1')).toBeUndefined();
  });

  it('throws in another workspace, and where this process cannot sign, with SCOPE_TOKEN_ENFORCE on', () => {
    mockConfig.internal.scopeTokenEnforce = true;
    context.workspaceId = 'ws2';
    expect(() => callScopeToken('ws1')).toThrow(ScopeTokenError);
    context.workspaceId = null;
    mockConfig.internal.scopeTokenSigningKey = '';
    expect(() => callScopeToken('ws1')).toThrow(ScopeTokenError);
  });
});
