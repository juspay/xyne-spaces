import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ sign: vi.fn(), org: vi.fn() }));
vi.mock('../../../../../../packages/xyne-claw-shared/browser/device', async original => ({
  ...(await original<object>()),
  toolSignature: mocks.sign,
  clawOrg: mocks.org,
}));

vi.mock('../../clients/apiClient', () => ({ apiInstance: {}, tabWorkspaceId: () => 'ws-1' }));
vi.mock('../../clients/queryClient', () => ({ queryClient: {} }));
vi.mock('../../../machines/authMachine', () => ({ authActor: {} }));
vi.mock('../../../utils/logger', () => ({ logger: {}, Event: {} }));
vi.mock('../clawRequest', () => ({
  CLAW_API_BASE: 'https://spaces.test/claw',
  clawApiRequest: vi.fn(),
  clawErrorText: (_error: unknown, fallback: string) => fallback,
}));

const { ClawDeviceSigningError, clawAdminActionErrorText, clawToolSignature } =
  await import('../clawDevice');

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sign.mockResolvedValue('signed');
});

const user = { name: 'U', email: 'u@example.com' };

it("signs a tool call in the org of this tab's workspace", async () => {
  mocks.org.mockResolvedValue('org-1');
  const call = { server: 'github', tool: 'create_issue', params: { title: 'x' } };
  expect(await clawToolSignature(call, user)).toBe('signed');
  expect(mocks.sign).toHaveBeenCalledWith({ ...call, org: 'org-1' });
  expect(mocks.org).toHaveBeenCalledWith(expect.any(String), { 'x-workspace-id': 'ws-1' });
});

it("shows a signing failure's own message, and copy for a refusal by its reason", () => {
  const failed = new ClawDeviceSigningError('passkeys-unsupported');
  expect(clawAdminActionErrorText(failed, 'Failed')).toBe(failed.message);
  expect(failed.message).toContain('Open Spaces in Chrome, Safari or Edge');
  expect(clawAdminActionErrorText(new Error('device-unknown'), 'Failed')).toContain('Try again.');
});
