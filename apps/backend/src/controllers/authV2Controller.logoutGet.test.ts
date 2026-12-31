/** GET sign-out ends the session only for a page someone opens. */
const mods = [
  '@/auth/core/sessions/authSessionService',
  '../services/loginCompletionService',
  '@/auth/core/sessions/oauthStateServiceV2',
  '@/auth/core/sessions/pkceServiceV2',
  '../services/userService',
  './microsoftAuthController',
  '@/bypassAcl/appCoreServices',
  '@/bypassAcl/authServices',
  '@/database/client',
  '@/framework/dashboardAccess',
  '@/auth/core/sessions/accessTokenService',
  '@/services/clawAgentService',
  '@/services/emailDomainPolicy',
  '@/services/googleOAuth',
  '@/services/legacyIdentityMigrationHelper',
  '@/services/organizationDomainService',
  '@/services/redisService',
  '@/utils/onboardingCookie',
  '@/auth/core/tokens/pendingAuthToken',
  '@/utils/publicUrls',
];
// A stand-in for any module: every property and every call gives another stand-in.
function anything(): unknown {
  const f = function () {};
  return new Proxy(f, {
    get: (_t, k) => (k === '__esModule' ? true : k === 'then' ? undefined : anything()),
    apply: () => anything(),
    construct: () => anything() as object,
  });
}
for (const m of mods) jest.mock(m, () => anything());
jest.mock('@/config/env', () => ({
  config: { email: { clientId: 'id', clientSecret: 'secret' } },
}));
jest.mock('../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('google-auth-library', () => ({ OAuth2Client: class {} }));
// The framework's routing isn't under test: a controller is its contract and its function, as framework/api.ts builds it.
jest.mock('@/framework/api', () => ({
  controller: (contract: unknown, a: unknown, b?: unknown) => ({
    kind: 'CONTROLLER',
    contract,
    fn: typeof a === 'function' ? a : b,
  }),
  redirect: (url: string) => ({ redirect: url }),
  ContractError: class ContractError extends Error {
    constructor(
      readonly status: number,
      readonly body: unknown
    ) {
      super(`HTTP ${String(status)}`);
    }
  },
}));
// ESM packages jest does not load: the controller only names their enums and route contracts here.
jest.mock('@xyne/shared', () => anything());
jest.mock('@xyne/spec', () => anything());

import { AuthV2Controller } from './authV2Controller';

type Fn = (input: unknown, reply: unknown) => unknown;
const make = () => {
  const c = new AuthV2Controller();
  const signOut = jest.fn(() => ({ success: true }));
  (c.logout as unknown as { fn: Fn }).fn = signOut;
  const get = (headers: Record<string, string>) =>
    (c.logoutGet as unknown as { fn: Fn }).fn({ headers, body: { signOut: true } }, {});
  return { get, signOut };
};

describe('GET /auth/logout', () => {
  it.each(['image', 'script', 'iframe', 'empty', 'style'])(
    'refuses a browser request marked %s, before signing anyone out',
    (dest) => {
      const { get, signOut } = make();
      expect(() => get({ 'sec-fetch-dest': dest })).toThrow(
        expect.objectContaining({ status: 403 })
      );
      expect(signOut).not.toHaveBeenCalled();
    }
  );

  it('signs out a page someone opens, without the POST-only device revoke', () => {
    const { get, signOut } = make();
    expect(get({ 'sec-fetch-dest': 'document' })).toEqual({ success: true });
    expect(signOut).toHaveBeenCalledWith(expect.objectContaining({ body: undefined }), {});
  });

  it('signs out a request with no mark (an older browser, a script), as before', () => {
    const { get, signOut } = make();
    get({});
    expect(signOut).toHaveBeenCalledTimes(1);
  });
});
