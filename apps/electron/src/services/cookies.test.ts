import { expect, it, vi } from 'vitest';

type Cookie = { name: string; value: string; domain: string; path: string };
const jar = vi.hoisted(() => ({ cookies: [] as Cookie[], set: vi.fn(async () => undefined) }));
vi.mock('electron', () => ({
  session: {
    defaultSession: {
      cookies: {
        // As Chromium matches a url: only cookies whose path covers it.
        get: async ({ url }: { url: string }) => {
          const at = new URL(url).pathname;
          return jar.cookies.filter(({ path }) => path === '/' || at === path || at.startsWith(`${path}/`));
        },
      },
    },
    fromPartition: () => ({ cookies: { set: jar.set } }),
  },
}));
vi.mock('electron-log/main', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('./logger/Logger', () => ({ Logger: { logError: vi.fn() } }));

import { syncXyneCookiesToBrowserPanel } from './cookies';

it('copies each sign-in cookie to the browser panel once, on its own path', async () => {
  const cookie = (name: string, path: string): Cookie => ({ name, path, value: 'v', domain: 'spaces.example' });
  jar.cookies = [
    cookie('last', '/'),
    cookie('login', '/api'),
    cookie('login', '/zero'),
    cookie('claw', '/claw/api'),
    cookie('refresh', '/api/auth/refresh-session'),
  ];
  await syncXyneCookiesToBrowserPanel('https://spaces.example/chat/1');
  const copied = (jar.set.mock.calls as unknown as [Cookie][]).map(([c]) => `${c.name} ${c.path}`);
  expect(copied.sort()).toEqual(['claw /claw/api', 'last /', 'login /api', 'login /zero']);
});
