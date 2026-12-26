import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ box: vi.fn(), sign: vi.fn(), request: vi.fn() }));
vi.mock('../clawDevice', () => ({
  clawConnectionHeaders: vi.fn(),
  clawConnectorBox: mocks.box,
  clawOAuthStartSignature: mocks.sign,
  signedInPasskeyUser: vi.fn(),
}));
vi.mock('../clawRequest', () => ({ clawApiRequest: mocks.request }));
vi.mock('../clawOAuthHandback', () => ({ appHandback: vi.fn() }));
vi.mock('../../../routes/AIScreen/library/shared/pickers/mcp/oauthReturnTo', () => ({
  currentOAuthReturnTo: () => 'https://spaces.test/ws/ai',
}));

const { connectorCredentialsBody, startMcpOAuth } = await import('../clawMcpService');

const intake = { path: 'creds/mcp/user/srv-1', kind: 'mcp:google' };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.request.mockImplementation((path: string) =>
    Promise.resolve(path.endsWith('/intake') ? intake : { authUrl: 'https://provider.test' }),
  );
  mocks.box.mockResolvedValue({ sealed: 's', deviceSignature: 'signed' });
  mocks.sign.mockResolvedValue('signed');
});

it('signs a box also when there is nothing to type', async () => {
  const body = await connectorCredentialsBody('/x/intake', 'user-1', { token: ' ' });
  expect(mocks.box).toHaveBeenCalledWith(intake, {});
  expect(body).toEqual({ box: { sealed: 's', deviceSignature: 'signed' } });
});

it("starts a sign-in with this browser's signature for the picked connector's credential", async () => {
  expect(await startMcpOAuth('user-1', 'google')).toBe('https://provider.test');
  expect(mocks.sign).toHaveBeenCalledWith(intake, 'google');
  const [path, options] = mocks.request.mock.calls[1] as [string, { body: string }];
  expect(path).toBe('/users/user-1/oauth/google/authorize');
  expect(JSON.parse(options.body)).toMatchObject({
    deviceSignature: 'signed',
    returnTo: 'https://spaces.test/ws/ai',
  });
});
