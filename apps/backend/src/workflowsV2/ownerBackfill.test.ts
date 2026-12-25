/**
 * backfillOwners: the named member owns every workflow, folder and credential that had no owner,
 * each is made public, and resources that already had an owner are left as they were.
 */
type Perm = { workspaceId: string; userId: string; resourceType: string; resourceId: string; role: string };

const users: Record<string, { workspaceId: string; userType: string }> = {
  admin: { workspaceId: 'ws_a', userType: 'USER' },
  bot: { workspaceId: 'ws_a', userType: 'APP' },
  elsewhere: { workspaceId: 'ws_b', userType: 'USER' },
};
let workflows: Array<{ id: string; workspaceId: string; isPublic: boolean }>;
let folders: Array<{ id: string; workspaceId: string; isPublic: boolean }>;
let credentials: Array<{ id: string; name: string; workspaceId: string; isPublic: boolean }>;
let perms: Perm[];

const setPublic =
  (rows: () => Array<{ id: string; workspaceId: string; isPublic: boolean }>) =>
  async ({ where, data }: { where: { id: string; workspaceId: string }; data: { isPublic: boolean } }) => {
    for (const row of rows()) if (row.id === where.id && row.workspaceId === where.workspaceId) row.isPublic = data.isPublic;
  };

jest.mock('@xyne/shared', () => ({ UserType: { USER: 'USER', APP: 'APP', AGENT: 'AGENT' } }));
jest.mock('./rolePolicy', () => ({
  WorkflowResourceRole: { Owner: 'owner', Editor: 'editor', Viewer: 'viewer' },
  WorkflowResourceType: { Workflow: 'workflow', Folder: 'folder', Credential: 'credential' },
}));
jest.mock('./permissions', () => ({ credentialPermissionId: (ws: string, name: string) => `${ws}:${name}` }));
jest.mock('@/database/client', () => ({
  db: {
    user: {
      findFirst: jest.fn(async ({ where }: { where: { id: string; workspaceId: string } }) => {
        const user = users[where.id];
        return user && user.workspaceId === where.workspaceId ? { userType: user.userType } : null;
      }),
    },
    workflow: {
      findMany: jest.fn(async ({ where }: { where: { workspaceId: string } }) => workflows.filter((w) => w.workspaceId === where.workspaceId)),
      updateMany: jest.fn(setPublic(() => workflows)),
    },
    workflowFolder: {
      findMany: jest.fn(async ({ where }: { where: { workspaceId: string } }) => folders.filter((f) => f.workspaceId === where.workspaceId)),
      updateMany: jest.fn(setPublic(() => folders)),
    },
    workflowCredential: {
      findMany: jest.fn(async ({ where }: { where: { workspaceId: string } }) => credentials.filter((c) => c.workspaceId === where.workspaceId)),
      updateMany: jest.fn(setPublic(() => credentials)),
    },
    workflowResourcePermission: {
      findMany: jest.fn(async ({ where }: { where: { workspaceId: string; role: string } }) =>
        perms.filter((p) => p.workspaceId === where.workspaceId && p.role === where.role),
      ),
      upsert: jest.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: { userId_resourceType_resourceId: { userId: string; resourceType: string; resourceId: string } };
          create: Perm;
          update: { role: string };
        }) => {
          const key = where.userId_resourceType_resourceId;
          const found = perms.find(
            (p) => p.userId === key.userId && p.resourceType === key.resourceType && p.resourceId === key.resourceId,
          );
          if (found) found.role = update.role;
          else perms.push({ ...create });
        },
      ),
    },
    $transaction: jest.fn(async (ops: Array<Promise<unknown>>) => Promise.all(ops)),
  },
}));

import { BackfillOwnerNotFoundError, backfillOwners } from './ownerBackfill';

beforeEach(() => {
  workflows = [
    { id: 'wf_old', workspaceId: 'ws_a', isPublic: true },
    { id: 'wf_new', workspaceId: 'ws_a', isPublic: false },
    { id: 'wf_b', workspaceId: 'ws_b', isPublic: true },
  ];
  folders = [{ id: 'fd_old', workspaceId: 'ws_a', isPublic: false }];
  credentials = [{ id: 'cr_1', name: 'prod-token', workspaceId: 'ws_a', isPublic: false }];
  perms = [
    // Made after roles existed: already has an owner, stays private and theirs.
    { workspaceId: 'ws_a', userId: 'someone', resourceType: 'workflow', resourceId: 'wf_new', role: 'owner' },
    // The admin already shares the old folder as a viewer: becomes its owner.
    { workspaceId: 'ws_a', userId: 'admin', resourceType: 'folder', resourceId: 'fd_old', role: 'viewer' },
  ];
});

describe('backfillOwners', () => {
  it('makes the named member owner of every ownerless resource, and makes each public', async () => {
    const result = await backfillOwners('ws_a', 'admin');

    expect(result).toEqual({ scanned: 4, changed: 3, skipped: 1, failed: 0, next: null });
    const ownerOf = (type: string, id: string) =>
      perms.filter((p) => p.resourceType === type && p.resourceId === id && p.role === 'owner').map((p) => p.userId);
    expect(ownerOf('workflow', 'wf_old')).toEqual(['admin']);
    expect(ownerOf('folder', 'fd_old')).toEqual(['admin']);
    expect(ownerOf('credential', 'ws_a:prod-token')).toEqual(['admin']);
    expect(workflows.find((w) => w.id === 'wf_old')?.isPublic).toBe(true);
    expect(folders[0]?.isPublic).toBe(true);
    expect(credentials[0]?.isPublic).toBe(true);
  });

  it('leaves a resource that already has an owner, and other workspaces, as they were', async () => {
    await backfillOwners('ws_a', 'admin');

    expect(perms.filter((p) => p.resourceId === 'wf_new').map((p) => [p.userId, p.role])).toEqual([['someone', 'owner']]);
    expect(workflows.find((w) => w.id === 'wf_new')?.isPublic).toBe(false);
    expect(perms.some((p) => p.resourceId === 'wf_b')).toBe(false);
  });

  it('changes nothing more when repeated', async () => {
    await backfillOwners('ws_a', 'admin');
    const again = await backfillOwners('ws_a', 'admin');

    expect(again).toEqual({ scanned: 4, changed: 0, skipped: 4, failed: 0, next: null });
  });

  it('refuses a user who is not a person in the workspace', async () => {
    await expect(backfillOwners('ws_a', 'bot')).rejects.toBeInstanceOf(BackfillOwnerNotFoundError);
    await expect(backfillOwners('ws_a', 'elsewhere')).rejects.toBeInstanceOf(BackfillOwnerNotFoundError);
    await expect(backfillOwners('ws_a', 'nobody')).rejects.toBeInstanceOf(BackfillOwnerNotFoundError);
    expect(perms).toHaveLength(2);
  });
});
