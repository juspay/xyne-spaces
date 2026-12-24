/* eslint-disable local-rules/no-fetch-use-axios -- the window.fetch wrapper itself is under test */
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  native: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
  refresh: vi.fn<() => Promise<string>>(),
}));
vi.hoisted(() => {
  vi.stubGlobal('window', {
    location: { href: 'https://spaces.example/chat', hostname: 'spaces.example' },
    fetch: mocks.native,
    setInterval: () => 0,
    addEventListener: () => undefined,
  });
});
vi.mock('../config', () => ({
  API_BASE_URL: 'https://spaces.example/api',
  FLUSH_INTERVAL_IN_MS: 1000,
  LOGGER_BASE_URL: '',
  MAX_BATCH_SIZE: 10,
  MAX_RETRIES: 1,
  ENABLE_REMOTE_LOGGING: false,
  isLocalhost: false,
}));
vi.mock('../hooks/usePlatform', () => ({ detectPlatform: () => 'web' }));
vi.mock('./reactNativeBridge', () => ({
  detectReactNativeWebView: () => false,
  reactNativeBridge: {},
  setReactNativeBridgeLogger: () => undefined,
}));
vi.mock('../services/clients/sessionRefresh', async original => ({
  ...(await original<typeof import('../services/clients/sessionRefresh')>()),
  refreshSessionOnce: mocks.refresh,
}));

await import('./logger');

const answers = (...statuses: number[]): void => {
  for (const status of statuses) mocks.native.mockResolvedValueOnce(new Response('{}', { status }));
};
const claw = '/claw/api/v1/agents';

beforeEach(() => {
  mocks.native.mockReset();
  mocks.refresh.mockReset().mockResolvedValue('ok');
});

it('renews the session and sends a refused Claw request again, once', async () => {
  answers(401, 200);
  const init = { method: 'POST', body: '{"a":1}' };
  expect((await window.fetch(claw, init)).status).toBe(200);
  expect(mocks.refresh).toHaveBeenCalledTimes(1);
  expect(mocks.native.mock.calls.map(([url, sent]) => [url, sent?.method, sent?.body])).toEqual([
    [claw, 'POST', init.body],
    [claw, 'POST', init.body],
  ]);

  answers(401, 401);
  expect((await window.fetch(claw)).status).toBe(401);
  expect(mocks.native).toHaveBeenCalledTimes(4);
});

it('does not send it again when the session could not be renewed', async () => {
  mocks.refresh.mockResolvedValue('failed');
  answers(401);
  expect((await window.fetch(claw)).status).toBe(401);
  expect(mocks.native).toHaveBeenCalledTimes(1);
});

it('leaves other answers and other sites alone', async () => {
  answers(403, 401);
  await window.fetch(claw);
  await window.fetch('https://other.example/claw/api/v1/agents');
  expect(mocks.refresh).not.toHaveBeenCalled();
  expect(mocks.native).toHaveBeenCalledTimes(2);
});
