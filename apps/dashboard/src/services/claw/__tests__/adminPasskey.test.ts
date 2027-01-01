import { beforeEach, expect, it, vi } from 'vitest';
import type { AgentRequestItem } from '../clawAdminTypes';
import type { OrgMemberRow } from '../clawOrgTypes';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  adminPasskey: vi.fn(),
  agentAdminPasskey: vi.fn(),
  changeOrgAdmin: vi.fn(),
  addOrgAdmins: vi.fn(),
  loading: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { loading: mocks.loading, dismiss: vi.fn() } }));
vi.mock('../../../../../../packages/xyne-claw-shared/browser/device', async original => ({
  ...(await original<object>()),
  clawOrg: () => Promise.resolve('org-1'),
  deviceClient: () => mocks,
}));
vi.mock('../../clients/apiClient', () => ({ apiInstance: {}, tabWorkspaceId: () => 'ws-1' }));
vi.mock('../../clients/queryClient', () => ({ queryClient: {} }));
vi.mock('../../../machines/authMachine', () => ({
  authActor: { getSnapshot: () => ({ context: { user: { name: 'A', email: 'a@example.com' } } }) },
}));
vi.mock('../../../utils/logger', () => ({ logger: {}, Event: {} }));

const { contentTarget } =
  await import('../../../../../../packages/xyne-claw-shared/browser/admin-approval');
const { HttpError } = await import('../../../../../../packages/xyne-claw-shared/browser/device');
const { ClawApiError, clawErrorText, isPasskeyCancelled } = await import('../clawRequest');
const { approveAgentRequest, promoteAgent } = await import('../clawAdminService');
const { addClawOrganizationMembers, updateClawOrganizationMemberRole } =
  await import('../clawOrgService');
const { addClawAgentShare, approveCloneRequest, deleteClawAgent, transferClawAgentOwnership } =
  await import('../clawAuthAgentsService');
const { deleteMcpServer } = await import('../clawMcpService');
const { deleteSkill, updateSkill } = await import('../clawSkillsService');
const { disableClawSubagent } = await import('../clawSubagentsService');

const HELPER = { id: 'agent-1', slug: 'helper' };
const REPORT = { id: 'skill-1', slug: 'report' };
const answers = (status: number, body: object): Response =>
  new Response(JSON.stringify(body), { status });
const ok = (data: unknown = {}): Response => answers(200, { success: true, data });
const asks = (action: string, target: string, role = 'agent-admin'): Response =>
  answers(403, { error: 'admin-passkey-required', action, target, role });
/** `METHOD path body` of each request, and the approval it carried. */
const sent = (): string[] =>
  mocks.fetch.mock.calls.map(([url, init]: [string, RequestInit]) =>
    [
      init.method,
      url.replace('/claw/api/v1', ''),
      init.body as string | undefined,
      (init.headers as Record<string, string>)['x-claw-admin-passkey'],
    ]
      .filter(Boolean)
      .join(' '),
  );
const member = (role: OrgMemberRow['role']): OrgMemberRow => ({
  userId: 'user-2',
  email: 'two@example.com',
  name: 'Two',
  role,
  joinedAt: '',
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', mocks.fetch);
  mocks.fetch.mockImplementation(() => Promise.resolve(ok()));
  mocks.adminPasskey.mockResolvedValue('org-proof');
  mocks.agentAdminPasskey.mockResolvedValue('agent-proof');
});

it('asks for the passkey once claw-auth says the change needs it, says what it is for, and sends it again', async () => {
  mocks.fetch.mockResolvedValueOnce(asks('agent-promote', 'agent-1 helper'));
  await promoteAgent('admin-1', HELPER);
  expect(mocks.loading).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ description: 'To make the agent helper available to everyone.' }),
  );
  expect(sent()).toEqual([
    'POST /agents/helper/promote',
    'POST /agents/helper/promote agent-proof',
  ]);
});

const request = {
  id: 'req-1',
  requestType: 'push_to_global',
  targetType: 'agent',
  agentId: 'agent-1',
  agentSlug: 'helper',
  requesterId: 'user-2',
} as AgentRequestItem;
it.each<[string, () => Promise<unknown>, string]>([
  [
    'request-approve',
    () => approveAgentRequest('a', request),
    'push_to_global agent agent-1 helper',
  ],
  [
    'agent-transfer',
    () => transferClawAgentOwnership(HELPER, 'a', 'user-2'),
    'agent-1 helper user-2',
  ],
  [
    'agent-share',
    () => addClawAgentShare(HELPER, 'a', 'user-2', 'EDITOR'),
    'agent-1 helper user-2 EDITOR',
  ],
  [
    'clone-approve',
    () => approveCloneRequest({ ...request, status: 'pending', createdAt: '' } as never, 'a'),
    'agent-1 helper user-2',
  ],
  [
    'skill-edit',
    () => updateSkill(REPORT, { enabled: false }, 'a'),
    `skill-1 report ${await contentTarget({ enabled: false })}`,
  ],
  ['skill-delete', () => deleteSkill(REPORT, 'a'), 'skill-1 report'],
  ['agent-delete', () => deleteClawAgent(HELPER, 'a'), 'agent-1 helper'],
  [
    'subagent-delete',
    () => disableClawSubagent({ id: 'sub-1', name: 'digger' }, 'a'),
    'sub-1 digger',
  ],
])('%s: the page shows all the approval names', async (action, change, target) => {
  mocks.fetch.mockResolvedValueOnce(asks(action, target));
  await change();
  expect(mocks.agentAdminPasskey).toHaveBeenCalledWith(expect.anything(), 'org-1', action, target);
  expect(mocks.fetch).toHaveBeenCalledTimes(2);
});

it("asks for an org admin's change of a connector", async () => {
  mocks.fetch.mockResolvedValueOnce(asks('mcp-connector-delete', 'acme', 'org-admin'));
  await deleteMcpServer('a', { id: 'server-1', type: 'acme' });
  expect(mocks.adminPasskey).toHaveBeenCalledWith(
    expect.anything(),
    'mcp-connector-delete',
    'acme',
  );
});

it("makes an admin with one prompt: the org's list of admins, then the role", async () => {
  await updateClawOrganizationMemberRole('org-1', member('MEMBER'), 'ADMIN', 'admin-1');
  expect(sent()).toEqual([
    'PATCH /organizations/org-1/members/user-2?check=1 {"role":"ADMIN"}',
    'PATCH /organizations/org-1/members/user-2 {"role":"ADMIN"}',
  ]);
  expect(mocks.changeOrgAdmin).toHaveBeenCalledWith(expect.anything(), 'org-1', 'add', 'user-2');
  expect(mocks.adminPasskey).not.toHaveBeenCalled();
});

it('makes a member an owner in two steps, and says so when the second is closed', async () => {
  mocks.fetch
    .mockResolvedValueOnce(ok())
    .mockResolvedValueOnce(ok())
    .mockResolvedValueOnce(asks('org-member-role', 'user-2 OWNER', 'org-admin'));
  mocks.adminPasskey.mockRejectedValue(new HttpError(400, 'passkey-cancelled'));
  await expect(
    updateClawOrganizationMemberRole('org-1', member('MEMBER'), 'OWNER', 'admin-1'),
  ).rejects.toThrow('Two is now an admin, but not an owner yet. Choose Owner again to finish.');
  expect(mocks.changeOrgAdmin).toHaveBeenCalledWith(expect.anything(), 'org-1', 'add', 'user-2');
});

const PEOPLE = [
  { id: 'user-3', name: 'Three' },
  { id: 'user-2', name: 'Two' },
];

it('adds several admins with one prompt, after asking whether all may be added', async () => {
  mocks.fetch
    .mockResolvedValueOnce(ok({ userIds: ['user-3', 'user-2'] }))
    .mockResolvedValue(ok({ results: [] }));
  await addClawOrganizationMembers('org-1', PEOPLE, 'ADMIN', 'admin-1');
  expect(mocks.addOrgAdmins).toHaveBeenCalledWith(expect.anything(), 'org-1', ['user-3', 'user-2']);
  expect(mocks.adminPasskey).not.toHaveBeenCalled();
});

it("stops when claw-auth names other people than the page's", async () => {
  for (const people of [PEOPLE, PEOPLE.slice(0, 1)]) {
    mocks.fetch.mockResolvedValueOnce(ok({ userId: 'user-9', userIds: ['user-3', 'user-9'] }));
    await expect(addClawOrganizationMembers('org-1', people, 'ADMIN', 'admin-1')).rejects.toThrow(
      'Reload it and try again.',
    );
  }
  expect(mocks.addOrgAdmins).not.toHaveBeenCalled();
  expect(mocks.changeOrgAdmin).not.toHaveBeenCalled();
});

it('says in words why nothing changed', async () => {
  const failed = async (err: Error): Promise<unknown> => {
    mocks.fetch.mockResolvedValueOnce(asks('agent-promote', 'agent-1 helper'));
    mocks.agentAdminPasskey.mockRejectedValueOnce(err);
    return promoteAgent('admin-1', HELPER).catch((e: unknown) => e);
  };
  const closed = await failed(new HttpError(400, 'passkey-cancelled'));
  expect(isPasskeyCancelled(closed)).toBe(true);
  expect(clawErrorText(closed, 'Failed')).toContain('nothing was changed');
  const outage = await failed(new HttpError(502, 'Device service unavailable'));
  expect(clawErrorText(outage, 'Failed')).toBe("Couldn't reach Claw. Try again.");
  expect(clawErrorText(new ClawApiError(403, 'Forbidden'), 'Failed')).toContain('permission');
  expect(mocks.fetch).toHaveBeenCalledTimes(2);
});
