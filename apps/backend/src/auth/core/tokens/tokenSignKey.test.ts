const USER_SEED = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
const SCOPE_SEED = '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb';

const mockConfig = { internal: { userTokenSigningKey: '', userTokenVerifyKey: '', scopeTokenSigningKey: '', scopeTokenVerifyKey: '' } };
jest.mock('@/config/env', () => ({ config: mockConfig }));

import { ed25519KeyFromSeed, ed25519PublicKeyHex } from '@/auth/core/tokens/edJws';
import { signToken, tokenKeyEnv, tokenSignKey, tokenVerifyKey, verifySignedToken } from '@/auth/core/tokens/tokenSignKey';

beforeEach(() => {
  mockConfig.internal.userTokenSigningKey = USER_SEED;
  mockConfig.internal.userTokenVerifyKey = '';
  mockConfig.internal.scopeTokenSigningKey = SCOPE_SEED;
  mockConfig.internal.scopeTokenVerifyKey = '';
});

describe('tokenSignKey', () => {
  it('keeps the user and scope keys apart', () => {
    const user = signToken('user', 'xyne-access', { sub: 'u1' });
    const scope = signToken('scope', 'enc-scope', { wid: 'ws1' });
    expect(verifySignedToken('user', user, 'xyne-access')).toMatchObject({ sub: 'u1' });
    expect(verifySignedToken('scope', scope, 'enc-scope')).toMatchObject({ wid: 'ws1' });
    expect(verifySignedToken('scope', user, 'xyne-access')).toBeNull();
    expect(verifySignedToken('user', scope, 'enc-scope')).toBeNull();
  });

  it('checks the token type', () => {
    expect(verifySignedToken('scope', signToken('scope', 'enc-scope', { wid: 'ws1' }), 'xyne-access')).toBeNull();
  });

  it('verifies with the verify key where there is no signing key', () => {
    const token = signToken('scope', 'enc-scope', { wid: 'ws1' });
    mockConfig.internal.scopeTokenSigningKey = '';
    expect(tokenSignKey('scope')).toBeNull();
    expect(tokenVerifyKey('scope')).toBeNull();
    mockConfig.internal.scopeTokenVerifyKey = ed25519PublicKeyHex(ed25519KeyFromSeed(SCOPE_SEED));
    expect(tokenVerifyKey('scope')).not.toBeNull();
    expect(verifySignedToken('scope', token, 'enc-scope')).toMatchObject({ wid: 'ws1' });
    // the user key is unaffected
    expect(tokenSignKey('user')).not.toBeNull();
  });

  it('throws naming the env when signing without a key', () => {
    mockConfig.internal.scopeTokenSigningKey = '';
    mockConfig.internal.userTokenSigningKey = '';
    expect(() => signToken('scope', 'enc-scope', {})).toThrow(/SCOPE_TOKEN_SIGNING_KEY is not set/);
    expect(() => signToken('user', 'xyne-access', {})).toThrow(/USER_TOKEN_SIGNING_KEY is not set/);
    expect(tokenKeyEnv('user')).toEqual({ signing: 'USER_TOKEN_SIGNING_KEY', verify: 'USER_TOKEN_VERIFY_KEY' });
  });
});
