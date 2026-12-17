import { beforeEach, describe, expect, it, vi } from 'vitest';

const asked = vi.hoisted(() => [] as string[]);
const spaces = vi.hoisted(() => vi.fn());
// the passkey prompt is device.ts's; here: what it is asked for, and how it ends
const passkey = vi.hoisted(() => vi.fn());
vi.mock('@/services/clients/apiClient', () => ({ apiInstance: { post: spaces } }));
vi.mock('@/hooks/useIsClawAdmin', () => ({ useClawUserId: () => 'claw-admin' }));
vi.mock('@/utils/apiError', async () => import('../../../../utils/apiError'));
vi.mock('@/services/claw/clawAdminService', async () => {
  vi.doMock('../../../../services/claw/clawDevice', () => ({
    clawAdminPasskeyHeaders: passkey,
  }));
  return import('../../../../services/claw/clawAdminService');
});
vi.mock('@/services/claw/sandboxEnvironmentRequestsService', () => ({
  sandboxAdminActionErrorText: (error: unknown, fallback: string) =>
    error instanceof Error ? `claw: ${error.message}` : fallback,
}));

const { profileSwitchErrorText, switchSandboxProfile } = await import('../useSandboxProfiles');
const of = (
  enabled: boolean,
  resetTurnsOn = false,
  userId: string | undefined = 'claw-admin',
): Parameters<typeof switchSandboxProfile>[0] => ({
  key: 'acme web',
  enabled,
  resetTurnsOn,
  userId,
});

describe('switching a sandbox profile', () => {
  beforeEach(() => {
    asked.length = 0;
    spaces.mockReset().mockImplementation((path: string, body: unknown) => {
      asked.push(`spaces ${path} ${JSON.stringify(body)}`);
      return Promise.resolve({});
    });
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

  it('off goes through Spaces and asks for no passkey', async () => {
    await switchSandboxProfile(of(false));
    expect(asked).toEqual(['spaces /sdlc/sandbox-profiles/acme%20web/enabled {"enabled":false}']);
  });

  it('on asks for the passkey for exactly this profile, and hands it to claw-auth, not to Spaces', async () => {
    await switchSandboxProfile(of(true));
    expect(asked).toEqual([
      'passkey sandbox-profile-enable acme web',
      'claw /claw/api/v1/admin/sandbox-repos/acme%20web/enabled TEST-ONLY-proof {"enabled":true}',
    ]);
  });

  it('on is a reset, with the passkey for that, when an unedited copy of the built-in is stored', async () => {
    await switchSandboxProfile(of(true, true));
    expect(asked).toEqual([
      'passkey sandbox-profile-reset acme web',
      'claw /claw/api/v1/admin/sandbox-repos/acme%20web/reset TEST-ONLY-proof {}',
    ]);
    asked.length = 0;
    await switchSandboxProfile(of(false, true));
    expect(asked).toEqual([expect.stringContaining('spaces ')]);
  });

  it('changes nothing when the passkey is not given', async () => {
    passkey.mockRejectedValue(new Error('passkey-cancelled'));
    await expect(switchSandboxProfile(of(true))).rejects.toThrow('passkey-cancelled');
    await expect(switchSandboxProfile(of(true, true))).rejects.toThrow('passkey-cancelled');
    await expect(switchSandboxProfile({ ...of(true), userId: undefined })).rejects.toThrow(
      'Sign in again',
    );
    expect(asked).toEqual([]);
  });

  it("says why it failed in Spaces' own words, or in claw-auth's", () => {
    const refused = Object.assign(new Error('Request failed with status code 403'), {
      isAxiosError: true,
      response: { data: { error: 'You cannot edit this sandbox profile' } },
    });
    expect(profileSwitchErrorText(refused, 'x')).toBe('You cannot edit this sandbox profile');
    expect(profileSwitchErrorText(new Error('not-an-approver'), 'x')).toBe('claw: not-an-approver');
  });
});
