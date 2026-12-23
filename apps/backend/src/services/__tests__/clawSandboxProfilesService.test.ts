// claw-auth is a stand-in (fetch): every answer and value here is made up by the test.
jest.mock('@/config/env', () => ({ config: { xyneClaw: { authUrl: 'http://claw-auth.test.invalid/' } } }));
jest.mock('@/claw/serviceAuth', () => ({
  serviceAuthHeaders: () => ({ 'x-service-assertion': 'TEST-ONLY-assertion' }),
}));
jest.mock('@/claw/workspaceFacts', () => ({
  workspaceQuery: async (workspaceId: string) => `workspaceId=${workspaceId}`,
}));

import {
  listClawSandboxProfiles,
  setClawSandboxProfileEnabled,
} from '@/services/clawSandboxProfilesService';

type Sent = { url: string; method: string; headers: Record<string, string>; body?: string };

describe("claw-auth's sandbox profile calls", () => {
  const sent: Sent[] = [];
  let answer: { status: number; body: unknown } = { status: 200, body: { success: true, data: {} } };

  beforeEach(() => {
    sent.length = 0;
    answer = { status: 200, body: { success: true, data: {} } };
    global.fetch = jest.fn(async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
      sent.push({ url, method: init.method, headers: init.headers, ...(init.body ? { body: init.body } : {}) });
      return new Response(JSON.stringify(answer.body), { status: answer.status });
    }) as unknown as typeof fetch;
  });

  it("sends a switch with the admin's passkey unchanged, under Spaces' own service assertion", async () => {
    await setClawSandboxProfileEnabled(
      'acme web',
      { enabled: true, workspaceId: 'ws-1', actorUserId: 'person-1' },
      'TEST-ONLY-proof'
    );
    expect(sent).toEqual([
      {
        url: 'http://claw-auth.test.invalid/claw/api/v1/internal/sandbox-profiles/acme%20web/enabled',
        method: 'POST',
        headers: {
          'x-claw-admin-passkey': 'TEST-ONLY-proof',
          'x-service-assertion': 'TEST-ONLY-assertion',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ enabled: true, workspaceId: 'ws-1', actorUserId: 'person-1' }),
      },
    ]);
  });

  it('sends no passkey with any other call', async () => {
    answer = { status: 200, body: { success: true, data: [] } };
    await listClawSandboxProfiles('ws-1');
    expect(sent.map((call) => Object.keys(call.headers))).toEqual([['x-service-assertion', 'content-type']]);
  });

  it("passes a refused passkey on with claw-auth's words, for the switch only", async () => {
    answer = { status: 403, body: { success: false, error: 'challenge-wrong-action' } };
    await expect(
      setClawSandboxProfileEnabled('acme-web', { enabled: false, workspaceId: 'ws-1', actorUserId: 'person-1' }, 'TEST-ONLY-proof')
    ).rejects.toMatchObject({ statusCode: 403, message: 'challenge-wrong-action' });
    // any other call's 403 stays Spaces' own failure, as before
    await expect(listClawSandboxProfiles('ws-1')).rejects.toThrow(/HTTP 403/);
  });
});
