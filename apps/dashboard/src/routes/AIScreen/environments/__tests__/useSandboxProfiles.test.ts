import { beforeEach, describe, expect, it, vi } from 'vitest';

const asked = vi.hoisted(() => [] as string[]);
const spaces = vi.hoisted(() => vi.fn());
// the passkey prompt is device.ts's; here: what it is asked for, and how it ends
const passkey = vi.hoisted(() => vi.fn());
vi.mock('@/services/clients/apiClient', () => ({ apiInstance: { post: spaces } }));
vi.mock('@/hooks/useIsAgentAdmin', () => ({ useClawUserId: () => 'claw-admin' }));
vi.mock('@/utils/apiError', async () => import('../../../../utils/apiError'));
vi.mock('@/services/claw/clawDevice', () => ({ clawAdminPasskeyHeaders: passkey }));
vi.mock('@/services/claw/sandboxEnvironmentRequestsService', () => ({
  sandboxAdminActionErrorText: (error: unknown, fallback: string) =>
    error instanceof Error ? `claw: ${error.message}` : fallback,
}));

const { profileSwitchErrorText, switchSandboxProfile } = await import('../useSandboxProfiles');
const of = (
  enabled: boolean,
  userId: string | undefined = 'claw-admin',
): Parameters<typeof switchSandboxProfile>[0] => ({
  key: 'acme web',
  enabled,
  userId,
});

describe('switching a sandbox profile', () => {
  beforeEach(() => {
    asked.length = 0;
    spaces
      .mockReset()
      .mockImplementation(
        (path: string, body: unknown, init?: { headers?: Record<string, string> }) => {
          asked.push(
            `spaces ${path} ${JSON.stringify(body)} ${JSON.stringify(init?.headers ?? {})}`,
          );
          return Promise.resolve({});
        },
      );
    passkey.mockReset().mockImplementation((action: string, target: string) => {
      asked.push(`passkey ${action} ${target}`);
      // eslint-disable-next-line @typescript-eslint/naming-convention -- an HTTP header name
      return Promise.resolve({ 'x-claw-admin-passkey': 'TEST-ONLY-proof' });
    });
    vi.stubGlobal(
      'fetch',
      (url: string, init: { headers: Record<string, string>; body: string }) => {
        asked.push(`claw ${url} ${init.headers['x-claw-admin-passkey']} ${init.body}`);
        return Promise.resolve(Response.json({ success: true, data: {} }));
      },
    );
  });

  it('off asks for the passkey for exactly this profile, and sends it with the switch to Spaces, never to claw-auth itself', async () => {
    await switchSandboxProfile(of(false));
    expect(asked).toEqual([
      'passkey sandbox-profile-disable acme web',
      'spaces /sdlc/sandbox-profiles/acme%20web/enabled {"enabled":false} {"x-claw-admin-passkey":"TEST-ONLY-proof"}',
    ]);
  });

  it('on asks for the passkey for exactly this profile, and sends it with the switch to Spaces, never to claw-auth itself', async () => {
    await switchSandboxProfile(of(true));
    expect(asked).toEqual([
      'passkey sandbox-profile-enable acme web',
      'spaces /sdlc/sandbox-profiles/acme%20web/enabled {"enabled":true} {"x-claw-admin-passkey":"TEST-ONLY-proof"}',
    ]);
  });

  it('changes nothing when the passkey is not given, on or off', async () => {
    passkey.mockRejectedValue(new Error('passkey-cancelled'));
    for (const enabled of [true, false]) {
      await expect(switchSandboxProfile(of(enabled))).rejects.toThrow('passkey-cancelled');
      await expect(switchSandboxProfile({ ...of(enabled), userId: undefined })).rejects.toThrow(
        'Sign in again',
      );
    }
    expect(asked).toEqual([]);
  });

  it("says why it failed in Spaces' own words (claw-auth's, passed on), or in the passkey prompt's", () => {
    const refused = Object.assign(new Error('Request failed with status code 403'), {
      isAxiosError: true,
      response: { data: { error: 'You cannot edit this sandbox profile' } },
    });
    expect(profileSwitchErrorText(refused, 'x')).toBe('You cannot edit this sandbox profile');
    expect(profileSwitchErrorText(new Error('TEST ONLY'), 'x')).toBe('claw: TEST ONLY');
  });
});
