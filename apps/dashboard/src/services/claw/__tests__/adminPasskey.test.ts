import { beforeEach, expect, it, vi } from 'vitest';
import type { AgentRequestItem } from '../clawAdminTypes';
import type { OrgMemberRow } from '../clawOrgTypes';

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  adminPasskey: vi.fn(),
  agentAdminPasskey: vi.fn(),
  changeOrgAdmin: vi.fn(),
  loading: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { loading: mocks.loading, dismiss: vi.fn() } }));
vi.mock('../../../../../../packages/xyne-claw-shared/browser/device', async original => ({
  ...(await original<object>()),
  clawOrg: () => Promise.resolve('org-1'),
  deviceClient: () => ({
    adminPasskey: mocks.adminPasskey,
    agentAdminPasskey: mocks.agentAdminPasskey,
    changeOrgAdmin: mocks.changeOrgAdmin,
  }),
}));
vi.mock('../../clients/apiClient', () => ({ apiInstance: {}, tabWorkspaceId: () => 'ws-1' }));
vi.mock('../../clients/queryClient', () => ({ queryClient: {} }));
vi.mock('../../../machines/authMachine', () => ({
  authActor: { getSnapshot: () => ({ context: { user: { name: 'A', email: 'a@example.com' } } }) },
}));
vi.mock('../../../utils/logger', () => ({ logger: {}, Event: {} }));
vi.mock('../clawRequest', async original => ({
  ...(await original<object>()),
  clawApiRequest: mocks.request,
}));

const { HttpError } = await import('../../../../../../packages/xyne-claw-shared/browser/device');
const { ClawApiError, clawErrorText, isPasskeyCancelled } = await import('../clawRequest');
const { approveAgentRequest, promoteAgent } = await import('../clawAdminService');
const { updateClawOrganizationMemberRole } = await import('../clawOrgService');

const needsPasskey = (): Error => new ClawApiError(403, 'admin-passkey-required');
const member = (role: OrgMemberRow['role']): OrgMemberRow => ({
  userId: 'user-2',
  email: 'two@example.com',
  name: 'Two',
  role,
  joinedAt: '',
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.adminPasskey.mockResolvedValue('org-proof');
  mocks.agentAdminPasskey.mockResolvedValue('agent-proof');
});

it('asks for the passkey only once claw-auth says the change needs it, and says what it is for', async () => {
  mocks.request.mockRejectedValueOnce(needsPasskey()).mockResolvedValue({});
  await promoteAgent('admin-1', 'helper');
  expect(mocks.agentAdminPasskey).toHaveBeenCalledWith(
    expect.anything(),
    'org-1',
    'agent-promote',
    'helper',
  );
  expect(mocks.loading).toHaveBeenCalledWith(expect.any(String), {
    description: 'To make the agent helper available to everyone.',
  });
  expect(mocks.request).toHaveBeenLastCalledWith(
    '/agents/helper/promote',
    expect.objectContaining({ headers: { 'x-claw-admin-passkey': 'agent-proof' } }),
  );
});

it('asks nothing when claw-auth refuses the change for another reason', async () => {
  mocks.request.mockRejectedValue(new ClawApiError(400, 'Agent is already global'));
  await expect(promoteAgent('admin-1', 'helper')).rejects.toThrow('Agent is already global');
  expect(mocks.agentAdminPasskey).not.toHaveBeenCalled();
});

it('approves the request the admin was shown', async () => {
  mocks.request.mockRejectedValueOnce(needsPasskey()).mockResolvedValue({});
  const asked = {
    id: 'req-1',
    requestType: 'push_to_global',
    targetType: 'agent',
    agentSlug: 'helper',
  } as AgentRequestItem;
  await approveAgentRequest('admin-1', asked);
  expect(mocks.agentAdminPasskey).toHaveBeenCalledWith(
    expect.anything(),
    'org-1',
    'request-approve',
    'push_to_global agent helper',
  );
});

it("makes an admin with one prompt: the org's list of admins, then the role", async () => {
  mocks.request.mockResolvedValue({});
  await updateClawOrganizationMemberRole('org-1', member('MEMBER'), 'ADMIN', 'admin-1');
  expect(mocks.request.mock.calls.map(([path]) => String(path))).toEqual([
    '/organizations/org-1/members/user-2?check=1',
    '/organizations/org-1/members/user-2',
  ]);
  expect(mocks.changeOrgAdmin).toHaveBeenCalledWith(expect.anything(), 'org-1', 'add', 'user-2');
  expect(mocks.adminPasskey).not.toHaveBeenCalled();
});

it('names the person and the new role, and says why nothing changed when the prompt was closed', async () => {
  mocks.request.mockRejectedValueOnce(needsPasskey());
  mocks.adminPasskey.mockRejectedValue(new HttpError(400, 'passkey-cancelled'));
  const failed = await updateClawOrganizationMemberRole(
    'org-1',
    member('ADMIN'),
    'OWNER',
    'admin-1',
  ).catch((err: unknown) => err);
  expect(mocks.adminPasskey).toHaveBeenCalledWith(
    expect.anything(),
    'org-member-role',
    'user-2 OWNER',
  );
  expect(isPasskeyCancelled(failed)).toBe(true);
  expect(clawErrorText(failed, 'Failed')).toContain('nothing was changed');
  expect(mocks.request).toHaveBeenCalledTimes(1);
});

it('makes a member an owner in two steps, and says so when the second is closed', async () => {
  mocks.request
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({})
    .mockRejectedValueOnce(needsPasskey());
  mocks.adminPasskey.mockRejectedValue(new HttpError(400, 'passkey-cancelled'));
  await expect(
    updateClawOrganizationMemberRole('org-1', member('MEMBER'), 'OWNER', 'admin-1'),
  ).rejects.toThrow('Two is now an admin, but not an owner yet. Choose Owner again to finish.');
  expect(mocks.changeOrgAdmin).toHaveBeenCalledWith(expect.anything(), 'org-1', 'add', 'user-2');
  expect(mocks.request.mock.calls[1]?.[1]).toMatchObject({
    body: JSON.stringify({ role: 'ADMIN' }),
  });
});

it('does not call an outage a missing permission', async () => {
  mocks.request.mockRejectedValueOnce(needsPasskey());
  mocks.agentAdminPasskey.mockRejectedValue(new HttpError(502, 'Device service unavailable'));
  const failed = await promoteAgent('admin-1', 'helper').catch((err: unknown) => err);
  expect(clawErrorText(failed, 'Failed')).toBe("Your passkey couldn't be used. Try again.");
});

it('says in words that a change needs the passkey, on a page that never asked for it', () => {
  expect(clawErrorText(needsPasskey(), 'Failed')).toContain('needs your passkey');
  expect(clawErrorText(new ClawApiError(403, 'Forbidden'), 'Failed')).toContain('permission');
});
