import { createPublicKey, verify } from 'node:crypto';

// RFC 8032 test 1 seed: a fixed, published key, so tokens signed here are the same in every run.
const SEED = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
const PUBLIC = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a';

const mockConfig = { internal: { tokenSigningKey: '' }, enc: { enableDbEncryption: true } };
const context: { workspaceId: string | null; userId?: string; request?: { authToken?: string } } = { workspaceId: null };

jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/database/tenant/context', () => ({
  currentWorkspaceId: () => context.workspaceId,
  getContextOrNull: () => (context.userId ? { userId: context.userId } : null),
  currentRequest: () => context.request ?? null,
}));
jest.mock('@/services/scopeParent', () => ({ ...jest.requireActual('@/services/scopeParent'), workspaceOfParent: jest.fn() }));

import {
  canMintScopeTokens,
  mintScopeToken,
  SCOPE_TOKEN_HEADER,
  scopeTokenOrg,
  scopeTokenParent,
  scopeTokenWorkspace,
  ScopeTokenError,
  verifyScopeToken,
  type MintInput,
} from './scopeToken';
import { runWithJobScope, runWithScopeParent } from '@/services/scopeContext';
import { callScopeToken, scopeHeadersFor, scopeTokenFor } from '@/services/scopeHeaders';
import * as scopeHeaders from '@/services/scopeHeaders';
import { ed25519KeyFromSeed, signEdJws } from '@/services/edJws';

const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(PUBLIC, 'hex')]), format: 'der', type: 'spki' });

function open(token: string) {
  const [header, payload, signature] = token.split('.');
  const valid = verify(null, Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(signature, 'base64url'));
  return { valid, header: JSON.parse(Buffer.from(header, 'base64url').toString()), claims: JSON.parse(Buffer.from(payload, 'base64url').toString()) };
}

const conv = { kind: 'conversation', id: 'c1' } as const;

beforeEach(() => {
  mockConfig.internal.tokenSigningKey = SEED;
  mockConfig.enc.enableDbEncryption = true;
  context.workspaceId = null;
  context.userId = undefined;
  context.request = undefined;
});

describe('mintScopeToken', () => {
  it('signs a token the public key verifies, with a parent and no expiry', () => {
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:notify', parent: { kind: 'canvas', id: 'c1' } });
    const { valid, header, claims } = open(token);
    expect(valid).toBe(true);
    expect(header).toEqual({ alg: 'EdDSA', typ: 'enc-scope' });
    expect(claims).toEqual({ sub: 'job:notify', wid: 'ws1', parent: 'canvas:c1' });
    expect(scopeTokenWorkspace(token)).toBe('ws1');
    expect(scopeTokenParent(token)).toEqual({ kind: 'canvas', id: 'c1' });
  });

  it('names the org of its workspace when given one', () => {
    const token = mintScopeToken({ wid: 'ws1', oid: 'o1', sub: 'job:report', parent: conv });
    expect(open(token).claims).toEqual({ sub: 'job:report', wid: 'ws1', oid: 'o1', parent: 'conversation:c1' });
    expect(scopeTokenOrg(token)).toBe('o1');
    expect(scopeTokenOrg(mintScopeToken({ wid: 'ws1', sub: 'x', parent: conv }))).toBeUndefined();
  });

  it('needs the key, a parent, and a workspace', () => {
    expect(() => mintScopeToken({ sub: 'x', parent: conv })).toThrow(ScopeTokenError);
    expect(() => mintScopeToken({ oid: 'o1', sub: 'x', parent: conv })).toThrow(/needs a workspace/);
    expect(() => mintScopeToken({ wid: 'ws1', sub: 'x' } as MintInput)).toThrow(ScopeTokenError);
    expect(() => mintScopeToken({ wid: 'ws1', sub: 'x', parent: { kind: 'conversation', id: '' } })).toThrow(ScopeTokenError);
    mockConfig.internal.tokenSigningKey = '';
    expect(canMintScopeTokens()).toBe(false);
    expect(() => mintScopeToken({ wid: 'ws1', sub: 'x', parent: conv })).toThrow(ScopeTokenError);
  });
});

describe('verifyScopeToken', () => {
  it('accepts only scope tokens this key signed', () => {
    const token = mintScopeToken({ wid: 'ws1', oid: 'o1', sub: 'job:q', parent: conv });
    expect(verifyScopeToken(token)).toEqual({ wid: 'ws1', oid: 'o1', sub: 'job:q', parent: 'conversation:c1' });
    const otherKey = ed25519KeyFromSeed('4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb');
    expect(verifyScopeToken(signEdJws('enc-scope', { wid: 'ws1', sub: 'x', parent: 'conversation:c1' }, otherKey))).toBeNull();
    expect(verifyScopeToken(signEdJws('xyne-access', { sub: 'u1', parent: 'conversation:c1' }, ed25519KeyFromSeed(SEED)))).toBeNull();
    expect(verifyScopeToken(signEdJws('enc-scope', { wid: 'ws1', sub: 'x' }, ed25519KeyFromSeed(SEED)))).toBeNull();
    expect(scopeTokenParent(signEdJws('xyne-access', { parent: 'conversation:c1' }, otherKey))).toBeNull();
  });
});

describe('scopeHeadersFor', () => {
  it('where the key is: the context workspace, never another one the call names, for the parent given', () => {
    context.workspaceId = 'ws1';
    context.userId = 'u1';
    expect(open(scopeHeadersFor({ workspaceId: 'ws1', parent: conv })[SCOPE_TOKEN_HEADER]).claims).toMatchObject({ wid: 'ws1', sub: 'user:u1', parent: 'conversation:c1' });
    expect(() => scopeHeadersFor({ workspaceId: 'ws2', parent: conv })).toThrow(ScopeTokenError);
    // provisioning names the workspace it is for, whatever the context, and the record it passes
    expect(open(scopeHeadersFor({ workspaceId: 'ws2', orgId: 'o1', explicit: true, parent: conv })[SCOPE_TOKEN_HEADER]).claims).toMatchObject({ wid: 'ws2', oid: 'o1', parent: 'conversation:c1' });
    // a call that names only an org has nothing to sign
    expect(() => scopeHeadersFor({ orgId: 'o1' })).toThrow(ScopeTokenError);
  });

  it('throws when it would sign with no parent to name', () => {
    context.workspaceId = 'ws1';
    expect(() => scopeHeadersFor({ workspaceId: 'ws1' })).toThrow(/parent/);
    expect(() => scopeHeadersFor({ workspaceAccessId: 'wa1' })).toThrow(ScopeTokenError);
  });

  it("takes the parent of the scope it runs in (a socket push, a job's)", () => {
    context.workspaceId = 'ws1';
    const pushed = runWithScopeParent({ kind: 'message', id: 'm1' }, () => scopeHeadersFor({ workspaceAccessId: 'wa1' })[SCOPE_TOKEN_HEADER]);
    expect(open(pushed).claims).toMatchObject({ wid: 'ws1', wsa: 'wa1', parent: 'message:m1' });
  });

  it('with no context, the workspace the call names', () => {
    expect(open(scopeHeadersFor({ workspaceId: 'ws3', parent: conv })[SCOPE_TOKEN_HEADER]).claims).toMatchObject({ wid: 'ws3', sub: 'service' });
    expect(() => scopeHeadersFor({ parent: conv })).toThrow(ScopeTokenError);
  });

  it('in a job or an internal hop, the backend passes the token it carries on, and signs only org-wide and provisioning calls', () => {
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:q', parent: conv });
    context.workspaceId = 'ws1';
    expect(runWithJobScope({ token, queue: 'q', parent: conv }, () => scopeHeadersFor({ workspaceId: 'ws1' }))).toEqual({ [SCOPE_TOKEN_HEADER]: token });
    expect(() => runWithJobScope({ token, queue: 'q' }, () => scopeHeadersFor({ workspaceId: 'ws2' }))).toThrow(ScopeTokenError);
    const org = runWithJobScope({ token, queue: 'q', parent: conv }, () => scopeHeadersFor({ orgId: 'o1' }))[SCOPE_TOKEN_HEADER];
    expect(org).not.toBe(token);
    // the job's parent comes before the org default
    expect(open(org).claims).toMatchObject({ oid: 'o1', parent: 'conversation:c1' });
  });

  it('in a worker: the job token; a job with none can make no call', () => {
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:q', parent: conv });
    mockConfig.internal.tokenSigningKey = '';
    expect(runWithJobScope({ token, queue: 'q' }, () => scopeHeadersFor({ workspaceId: 'ws1' }))).toEqual({ [SCOPE_TOKEN_HEADER]: token });
    expect(() => runWithJobScope({ token, queue: 'q' }, () => scopeHeadersFor({ workspaceId: 'ws2' }))).toThrow(ScopeTokenError);
    expect(() => runWithJobScope({ queue: 'cron' }, () => scopeHeadersFor({ workspaceId: 'ws1' }))).toThrow(ScopeTokenError);
    expect(() => scopeHeadersFor({ workspaceId: 'ws1' })).toThrow(ScopeTokenError);
    expect(scopeHeaders).not.toHaveProperty('JOB_NAME_HEADER');
    expect(scopeHeaders).not.toHaveProperty('queuedScopeToken');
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
    mockConfig.internal.tokenSigningKey = '';
    expect(scopeTokenFor({ workspaceId: 'ws1' })).toBe(accessToken);
    expect(scopeTokenFor({})).toBe(accessToken);
    expect(scopeHeadersFor({ workspaceId: 'ws1' })).toEqual({ 'x-scope-token': accessToken });
    expect(SCOPE_TOKEN_HEADER).toBe('x-scope-token');
  });

  it('signs a scope token for provisioning (explicit), and for an org-wide call only with a record to name', () => {
    const provisioning = scopeTokenFor({ workspaceId: 'ws2', orgId: 'o1', explicit: true, parent: conv })!;
    expect(open(provisioning)).toMatchObject({ valid: true, header: { typ: 'enc-scope' }, claims: { wid: 'ws2', oid: 'o1', sub: 'user:u1', parent: 'conversation:c1' } });
    expect(() => scopeTokenFor({ orgId: 'o1' })).toThrow(/pass target.parent/);
    expect(() => scopeTokenFor({ workspaceId: 'ws2', explicit: true })).toThrow(/pass target.parent/);
  });

  it('signs a scope token naming the login for another workspace login (wsa), in the context workspace', () => {
    const { valid, claims } = open(scopeTokenFor({ workspaceAccessId: 'wa2', parent: { kind: 'notification', id: 'n1' } })!);
    expect(valid).toBe(true);
    expect(claims).toMatchObject({ wid: 'ws1', wsa: 'wa2', sub: 'user:u1', parent: 'notification:n1' });
    expect(open(scopeTokenFor({ workspaceId: 'ws1', workspaceAccessId: 'wa2', parent: conv })!).claims).toMatchObject({ wid: 'ws1', wsa: 'wa2' });
  });

  it("throws for another workspace than the request's token names", () => {
    expect(() => scopeTokenFor({ workspaceId: 'ws2' })).toThrow(ScopeTokenError);
    context.workspaceId = null;
    expect(() => scopeTokenFor({ workspaceId: 'ws2' })).toThrow(ScopeTokenError);
  });

  it('a forwarded token comes first, of either kind; one for another workspace throws', () => {
    const job = mintScopeToken({ wid: 'ws1', sub: 'job:q', parent: conv });
    expect(runWithJobScope({ token: job, queue: 'q' }, () => scopeTokenFor({ workspaceId: 'ws1' }))).toBe(job);
    context.request = undefined;
    expect(runWithJobScope({ token: accessToken, queue: 'http' }, () => scopeTokenFor({ workspaceId: 'ws1' }))).toBe(accessToken);
    expect(() => runWithJobScope({ token: accessToken, queue: 'http' }, () => scopeTokenFor({ workspaceId: 'ws2' }))).toThrow(ScopeTokenError);
    expect(scopeTokenWorkspace(accessToken)).toBe('ws1');
  });

  it('with no request user, signs one for the parent given', () => {
    context.request = {};
    expect(open(scopeTokenFor({ workspaceId: 'ws1', parent: conv })!).claims).toMatchObject({ wid: 'ws1', sub: 'user:u1', parent: 'conversation:c1' });
  });
});

describe('callScopeToken', () => {
  it("names the call, in the call's workspace, for the transcription agent, with no expiry", () => {
    const { valid, claims } = open(callScopeToken('ws1', 'call-1'));
    expect(valid).toBe(true);
    expect(claims).toEqual({ wid: 'ws1', sub: 'job:transcription-agent', parent: 'call:call-1' });
    context.workspaceId = 'ws1';
    expect(open(callScopeToken('ws1', 'call-1')).claims.wid).toBe('ws1');
  });

  it('throws in another workspace, and where this process cannot sign', () => {
    context.workspaceId = 'ws2';
    expect(() => callScopeToken('ws1', 'room-1')).toThrow(ScopeTokenError);
    context.workspaceId = null;
    mockConfig.internal.tokenSigningKey = '';
    expect(() => callScopeToken('ws1', 'room-1')).toThrow(ScopeTokenError);
  });
});
