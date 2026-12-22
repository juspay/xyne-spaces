const SEED = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
const mockConfig = { internal: { encryptionScopeSigningKey: '' } };
const mockContext = jest.fn();
jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/database/tenant/context', () => ({ getContextOrNull: () => mockContext() }));

import { mintScopeToken, parseScopeSigningKey, scopeBodyHash, scopeSigningKey, ScopeTokenError, signScopeToken, type ScopeClaims } from './scopeToken';

// The vector the encryption service's scope_token tests verify (RFC 8032 test 1 seed): keep both in step.
const BODY = '{"entityId":"ws1","entityType":"WORKSPACE","items":[]}';
const TOKEN =
  'eyJhbGciOiJFZERTQSIsInR5cCI6ImVuYy1zY29wZSIsImtpZCI6IjEifQ' +
  '.eyJpZCI6InRvazEiLCJzdWIiOiJ1c2VyOnUxIiwid2lkIjoid3MxIiwiam9iVHlwZSI6IndvcmtzcGFjZSIsIm9wIjoiL2ludGVybmFsL2VuY3J5cHRpb24vc2VydmVyL2Rlcml2ZS1mYWN0cyIsImJvZHlIYXNoIjoiYTVMT1UxWmE3LU1wMDJNTERubEIxVlY5QVU3b2lBRnBFLUVyMkhxNUkzRSIsImlhdCI6MTgwMDAwMDAwMCwiZXhwIjoxODAwMDAwMDYwfQ' +
  '._ZyiGP6C5NO-X79KHjbqYRhdbfEuzlO8BmjwDjQh0C3iduyJR0ZVh5jT6xM9JJFxLvggWxD5GMD8DQsaBg1ABQ';

describe('scope token', () => {
  it('signs the shared vector exactly', () => {
    const claims: ScopeClaims = {
      id: 'tok1',
      sub: 'user:u1',
      wid: 'ws1',
      jobType: 'workspace',
      op: '/internal/encryption/server/derive-facts',
      bodyHash: scopeBodyHash(BODY),
      iat: 1800000000,
      exp: 1800000060,
    };
    expect(claims.bodyHash).toBe('a5LOU1Za7-Mp02MLDnlB1VV9AU7oiAFpE-Er2Hq5I3E');
    expect(signScopeToken(claims, parseScopeSigningKey(`1:${SEED}`)!)).toBe(TOKEN);
  });

  it('has no key when ENC_SCOPE_SIGNING_KEY is empty', () => {
    expect(parseScopeSigningKey('')).toBeNull();
    expect(scopeSigningKey()).toBeNull();
    expect(() => mintScopeToken('/op', BODY)).toThrow('ENC_SCOPE_SIGNING_KEY is not set');
  });
});

describe('mintScopeToken', () => {
  beforeAll(() => {
    mockConfig.internal.encryptionScopeSigningKey = `1:${SEED}`;
  });
  const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as ScopeClaims;

  it('takes the workspace from the scope the work runs in', () => {
    mockContext.mockReturnValue({ userId: 'svc1', workspaceId: 'ws1', actor: 'service' });
    const token = mintScopeToken('/op', BODY, 'ws1', { jobType: 'call', jobId: 'room1' });
    expect(claimsOf(token)).toMatchObject({ sub: 'service:svc1', wid: 'ws1', jobType: 'call', jobId: 'room1', op: '/op', bodyHash: scopeBodyHash(BODY) });
    expect(claimsOf(token).exp - claimsOf(token).iat).toBe(60);
  });

  it('refuses work outside a workspace, and a body naming another workspace', () => {
    mockContext.mockReturnValue(null);
    expect(() => mintScopeToken('/op', BODY)).toThrow(ScopeTokenError);
    mockContext.mockReturnValue({ userId: 'system', workspaceId: 'system', actor: 'system' });
    expect(() => mintScopeToken('/op', BODY)).toThrow('no workspace scope');
    mockContext.mockReturnValue({ userId: 'svc1', workspaceId: 'ws1', actor: 'service' });
    expect(() => mintScopeToken('/op', BODY, 'ws2')).toThrow('names another workspace');
  });
});
