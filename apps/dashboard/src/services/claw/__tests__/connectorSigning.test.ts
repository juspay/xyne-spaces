import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ box: vi.fn(), sign: vi.fn(), request: vi.fn() }));
vi.mock('../clawDevice', () => ({
  clawAdminRequest: (_userId: string, _change: unknown, path: string, init: RequestInit): unknown =>
    mocks.request(path, init),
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

const { connectorCredentialsBody, startMcpOAuth, updateMcpDefinition } =
  await import('../clawMcpService');

const place = { path: 'creds/mcp/user/srv-1', kind: 'mcp:google' };
const intake = { ...place };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.request.mockImplementation((path: string) =>
    Promise.resolve(path.endsWith('/intake') ? intake : { authUrl: 'https://provider.test' }),
  );
  mocks.box.mockResolvedValue({ sealed: 's', deviceSignature: 'signed' });
  mocks.sign.mockResolvedValue('signed');
});

it('signs a box also when there is nothing to type', async () => {
  const body = await connectorCredentialsBody('/x/intake', 'user-1', place, { token: ' ' });
  expect(mocks.box).toHaveBeenCalledWith(intake, place, {});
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

it('sends the whole definition on an edit, with only what changed changed', async () => {
  const headers = { Authorization: 'Bearer {{token}}' };
  const server = {
    type: 'acme',
    transport: 'http',
    name: 'Acme',
    url: 'https://mcp.acme.example',
    httpConfigTemplate: { url: 'https://mcp.acme.example/{{ws}}/sse', headers },
  } as unknown as Parameters<typeof updateMcpDefinition>[1];
  const sent = (): unknown =>
    JSON.parse((mocks.request.mock.lastCall as [string, { body: string }])[1].body);

  await updateMcpDefinition('user-1', server, { name: 'Acme 2', url: server.url });
  expect(sent()).toMatchObject({
    name: 'Acme 2',
    url: server.url,
    httpConfigTemplate: server.httpConfigTemplate,
  });
  const url = 'https://new.acme.example/sse';
  await updateMcpDefinition('user-1', server, { name: 'Acme', url });
  expect(sent()).toMatchObject({ url, httpConfigTemplate: { url, headers } });
});
