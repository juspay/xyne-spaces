import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('window', {
  location: { href: 'https://spaces.example/chat' },
  setInterval: vi.fn(),
});
vi.mock('../../config', () => ({ API_BASE_URL: 'https://spaces.example/api' }));

const { claimAxiosRetry, isBackendUrl, isSessionUrl } = await import('./sessionRefresh');

describe('requests a session refresh can help', () => {
  it.each([
    'https://spaces.example/api/auth/me',
    '/claw/api/v1/agents',
    'https://spaces.example/claw/api/v1/agents?limit=1',
  ])('covers %s', url => {
    expect(isSessionUrl(url)).toBe(true);
    expect(claimAxiosRetry(401, { url })).toBe(true);
  });

  it.each([
    'https://other.example/claw/api/v1/agents',
    'https://spaces.example/clawed',
    'https://spaces.example/assets/x.js',
  ])('leaves %s alone', url => {
    expect(isSessionUrl(url)).toBe(false);
    expect(claimAxiosRetry(401, { url })).toBe(false);
  });

  it('retries a Claw request once, and never on a final code', () => {
    const config = { url: '/claw/api/v1/agents' };
    expect(claimAxiosRetry(401, config)).toBe(true);
    expect(claimAxiosRetry(401, config)).toBe(false);
    expect(claimAxiosRetry(401, { url: config.url }, { code: 'SESSION_REVOKED' })).toBe(false);
  });

  it('does not count claw-auth as the backend', () => {
    expect(isBackendUrl('/claw/api/v1/agents')).toBe(false);
  });
});
