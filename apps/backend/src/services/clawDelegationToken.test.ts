import { createHash, generateKeyPairSync, verify, type KeyObject } from 'crypto';

const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const privatePem = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

const mockConfig = { xyneClaw: { delegationPrivateKey: privatePem, delegationKeyId: 'spaces-test' } };
jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));

import {
  clawDelegationHeaders,
  mintClawSessionToken,
  CLAW_DELEGATION_HEADER,
  CLAW_DELEGATION_TYP,
  CLAW_SESSION_TYP,
} from './clawDelegationToken';

/** The checks claw-auth makes (lib/spaces-delegation.ts), done with node:crypto. */
function verifyLikeClawAuth(token: string, publicKey: KeyObject) {
  const [h, p, sig] = token.split('.');
  const header = JSON.parse(Buffer.from(h!, 'base64url').toString());
  const payload = JSON.parse(Buffer.from(p!, 'base64url').toString());
  const ok = verify('sha256', Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig!, 'base64url'));
  return { ok, header, payload };
}

const GET = { method: 'GET', url: 'http://claw-auth.local/claw/api/v1/test' };
const requestToken = (userId = 'user-1'): string => clawDelegationHeaders(userId, GET)[CLAW_DELEGATION_HEADER]!;
const session = { spacesUserId: 'user-1', workspaceId: 'ws-1', principalId: 'p-1' };

describe('clawDelegationToken', () => {
  beforeEach(() => {
    mockConfig.xyneClaw.delegationPrivateKey = privatePem;
  });

  it('mints a request token of its own type, for claw-auth', () => {
    const token = clawDelegationHeaders('user-1', GET, 'ws-1', 'test')[CLAW_DELEGATION_HEADER]!;
    const { ok, header, payload } = verifyLikeClawAuth(token, keys.publicKey);
    expect(ok).toBe(true);
    expect(header).toEqual({ alg: 'ES256', typ: CLAW_DELEGATION_TYP, kid: 'spaces-test' });
    expect(CLAW_DELEGATION_TYP).toBe('xyne-spaces-delegation+jwt');
    expect(payload).toMatchObject({ iss: 'xyne-spaces', aud: 'xyne-claw-auth', sub: 'user-1', ws: 'ws-1', prp: 'test' });
    expect(typeof payload.jti).toBe('string');
    expect(payload.exp - payload.iat).toBe(300);
  });

  it('mints a session token of another type, addressed to Spaces itself, never to claw-auth', () => {
    const { ok, header, payload } = verifyLikeClawAuth(mintClawSessionToken(session)!, keys.publicKey);
    expect(ok).toBe(true);
    expect(header).toEqual({ alg: 'ES256', typ: CLAW_SESSION_TYP, kid: 'spaces-test' });
    expect(payload).toMatchObject({ iss: 'xyne-spaces', aud: 'xyne-spaces', sub: 'user-1', ws: 'ws-1', prp: 'session:p-1' });
    expect(payload.htm).toBeUndefined();
  });

  it('does not verify against a different public key', () => {
    const token = requestToken();
    const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    expect(verifyLikeClawAuth(token, other.publicKey).ok).toBe(false);
  });

  it('returns no header when no key is configured, so callers fall back to the legacy contract', () => {
    mockConfig.xyneClaw.delegationPrivateKey = '';
    expect(mintClawSessionToken(session)).toBeUndefined();
    expect(clawDelegationHeaders('user-1', GET)).toEqual({});
  });

  it('refuses a non P-256 key', () => {
    mockConfig.xyneClaw.delegationPrivateKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
      .privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    expect(mintClawSessionToken(session)).toBeUndefined();
    expect(clawDelegationHeaders('user-1', GET)).toEqual({});
  });

  it('returns no header for an empty user, and uses the header name claw-auth reads', () => {
    expect(clawDelegationHeaders('', GET)).toEqual({});
    expect(clawDelegationHeaders(undefined, GET)).toEqual({});
    expect(Object.keys(clawDelegationHeaders('user-1', GET))).toEqual([CLAW_DELEGATION_HEADER]);
    expect(CLAW_DELEGATION_HEADER).toBe('x-spaces-delegation');
  });

  it('binds the token to one request: method, path and query, body hash; a fresh jti each time', () => {
    const body = JSON.stringify({ conversationId: 'c-1' });
    const request = { method: 'post', url: 'http://claw-auth.local/claw/api/v1/agent-chat/a/chat/cancel?x=1', body };
    const first = verifyLikeClawAuth(clawDelegationHeaders('user-1', request, 'ws-1')[CLAW_DELEGATION_HEADER]!, keys.publicKey);
    expect(first.ok).toBe(true);
    expect(first.payload).toMatchObject({
      sub: 'user-1',
      ws: 'ws-1',
      htm: 'POST',
      htu: '/claw/api/v1/agent-chat/a/chat/cancel?x=1',
      bh: createHash('sha256').update(body).digest('hex'),
    });
    const second = verifyLikeClawAuth(clawDelegationHeaders('user-1', request)[CLAW_DELEGATION_HEADER]!, keys.publicKey);
    expect(second.payload.jti).not.toBe(first.payload.jti);
    expect(verifyLikeClawAuth(clawDelegationHeaders('user-1', GET)[CLAW_DELEGATION_HEADER]!, keys.publicKey).payload.bh)
      .toBe(createHash('sha256').update('').digest('hex'));
  });
});
