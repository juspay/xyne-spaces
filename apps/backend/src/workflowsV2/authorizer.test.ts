import type { CredentialRecord, ExecutionRecord, FolderRecord, ResourceRef, WorkflowRecord } from '@xyne/workflow-sdk';
import { XyneWorkflowAuthorizer } from './authorizer';

// The package ships ESM only, which this jest setup cannot load; the authorizer needs only its
// action lists, copied here from @xyne/workflow-sdk's authz/types.
jest.mock(
  '@xyne/workflow-sdk',
  () => ({
    WORKFLOW_ACTIONS: ['workflow:read', 'workflow:update', 'workflow:delete', 'workflow:activate', 'workflow:approve', 'workflow:run', 'workflow:share'],
    FOLDER_ACTIONS: ['folder:read', 'folder:update', 'folder:delete', 'folder:share'],
    CONTAINER_ACTIONS: ['workflow:create', 'folder:create', 'template:create'],
    EXECUTION_ACTIONS: ['execution:read', 'execution:approve', 'execution:rerun', 'execution:cancel'],
    CREDENTIAL_ACTIONS: ['credential:read', 'credential:manage'],
    TEMPLATE_ACTIONS: ['template:read', 'template:manage'],
  }),
  { virtual: true },
);
// Likewise @xyne/shared (ESM dist, and its source pulls in Zero): only the enum used here.
jest.mock('@xyne/shared', () => ({
  UserType: { USER: 'USER', APP: 'APP', AGENT: 'AGENT' },
  AccessType: { READ: 'READ', WRITE: 'WRITE', ADMIN: 'ADMIN' },
}));
const { EXECUTION_ACTIONS, WORKFLOW_ACTIONS } = jest.requireMock<{ EXECUTION_ACTIONS: string[]; WORKFLOW_ACTIONS: string[] }>(
  '@xyne/workflow-sdk',
);

// ─── Fixtures: what the database holds ─────────────────────────────────────────────────────────
// Runs and the workspace each belongs to; workflows and whether they are public; roles by user.
const runs: Record<string, { workspaceId: string; workflowId: string }> = {
  ex_private: { workspaceId: 'ws_a', workflowId: 'wf_private' },
  ex_public: { workspaceId: 'ws_a', workflowId: 'wf_public' },
  ex_other_ws: { workspaceId: 'ws_b', workflowId: 'wf_b' },
};
const workflowsPublic: Record<string, boolean> = { wf_private: false, wf_public: true };
const grants: Array<{ userId: string; resourceType: string; resourceId: string; role: string }> = [
  { userId: 'owner', resourceType: 'workflow', resourceId: 'wf_private', role: 'owner' },
  { userId: 'editor', resourceType: 'workflow', resourceId: 'wf_private', role: 'editor' },
  { userId: 'viewer', resourceType: 'workflow', resourceId: 'wf_private', role: 'viewer' },
  { userId: 'editor', resourceType: 'folder', resourceId: 'fd_private', role: 'editor' },
  // Named approvers on step `ask` of the private workflow, holding no role on the workflow itself.
  { userId: 'approver', resourceType: 'approvalStep', resourceId: 'wf_private:ask', role: 'editor' },
  { userId: 'cc', resourceType: 'approvalStep', resourceId: 'wf_private:ask', role: 'viewer' },
  // Named on another step only.
  { userId: 'other_step', resourceType: 'approvalStep', resourceId: 'wf_private:review', role: 'editor' },
  // Roles on credential `prod-token` of ws_a, held on `<workspaceId>:<name>`.
  { userId: 'owner', resourceType: 'credential', resourceId: 'ws_a:prod-token', role: 'owner' },
  { userId: 'editor', resourceType: 'credential', resourceId: 'ws_a:prod-token', role: 'editor' },
  { userId: 'viewer', resourceType: 'credential', resourceId: 'ws_a:prod-token', role: 'viewer' },
  // The same name in another workspace: never a role on ws_a's credential.
  { userId: 'stranger', resourceType: 'credential', resourceId: 'ws_b:prod-token', role: 'owner' },
];
const userTypes: Record<string, string> = { app_bot: 'APP', claw_bot: 'AGENT' };
// WORKFLOWS ADMIN (workspace owners and admins): the only ones who may approve for go-live.
const workflowsAdmins = new Set(['admin_editor', 'admin_stranger', 'admin_owner']);
grants.push(
  { userId: 'admin_editor', resourceType: 'workflow', resourceId: 'wf_private', role: 'editor' },
  { userId: 'admin_owner', resourceType: 'workflow', resourceId: 'wf_private', role: 'owner' },
);

jest.mock('@/database/repositories', () => ({
  repositories: {
    resources: { findByName: jest.fn(async (name: string) => (name === 'WORKFLOWS' ? { id: 'res_workflows' } : null)) },
    resourceAccess: {
      hasAccess: jest.fn(
        async (userId: string, resourceId: string, access: string) =>
          resourceId === 'res_workflows' && access === 'ADMIN' && workflowsAdmins.has(userId),
      ),
    },
  },
}));

jest.mock('@/database/client', () => ({
  db: {
    // Each run's workspace, as its row stores it (executionWorkspaces).
    workflowExecution: {
      findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.filter((id) => runs[id]).map((id) => ({ id, workspaceId: runs[id]!.workspaceId })),
      ),
    },
    workflow: {
      findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.filter((id) => id in workflowsPublic).map((id) => ({ id, isPublic: workflowsPublic[id] })),
      ),
    },
    workflowResourcePermission: {
      // Answers rolesFor (OR of exact refs) and gateGrantsFor (one type, OR of id prefixes).
      findMany: jest.fn(
        async ({
          where,
        }: {
          where: {
            userId: string;
            resourceType?: string;
            OR: Array<{ resourceType?: string; resourceId: string | { startsWith: string } }>;
          };
        }) =>
          grants.filter(
            (g) =>
              g.userId === where.userId &&
              (where.resourceType === undefined || where.resourceType === g.resourceType) &&
              where.OR.some((ref) =>
                typeof ref.resourceId === 'string'
                  ? ref.resourceType === g.resourceType && ref.resourceId === g.resourceId
                  : g.resourceId.startsWith(ref.resourceId.startsWith),
              ),
          ),
      ),
    },
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({ userType: userTypes[where.id] ?? 'USER' })),
    },
  },
}));

jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));

// ─── Refs ──────────────────────────────────────────────────────────────────────────────────────
const workflow = (id: string, isPublic: boolean, workspaceId = 'ws_a'): ResourceRef => ({
  type: 'workflow',
  id,
  record: { id, attributes: { workspaceId, isPublic } } as unknown as WorkflowRecord,
});
const folder = (id: string, isPublic: boolean, workspaceId = 'ws_a'): ResourceRef => ({
  type: 'folder',
  id,
  record: { id, attributes: { workspaceId, isPublic } } as unknown as FolderRecord,
});
const execution = (id: string): ResourceRef => ({
  type: 'execution',
  id,
  record: { id, workflowId: runs[id]?.workflowId ?? 'wf_gone', status: 'EXTERNAL_WAIT', createdAt: new Date() } as ExecutionRecord,
});
const gate = (executionId: string): ResourceRef => ({
  type: 'approvalStep',
  id: 'start/ask',
  record: { stepId: 'ask', executionId, workflowId: runs[executionId]?.workflowId ?? 'wf_gone', folderId: 'default' },
});

const credential = (name: string, isPublic: boolean, workspaceId = 'ws_a'): ResourceRef => ({
  type: 'credential',
  id: name,
  record: { id: name, name, type: 'bearer', attributes: { workspaceId, isPublic } } as unknown as CredentialRecord,
});

const as = (userId: string) => ({ userId, workspaceId: 'ws_a' });
const WORKFLOW_BOT = WORKFLOW_ACTIONS.filter((a) => a !== 'workflow:approve');
const WORKFLOW_EDIT = WORKFLOW_BOT;

describe('XyneWorkflowAuthorizer', () => {
  const authorizer = new XyneWorkflowAuthorizer();

  describe('people: roles on a workflow', () => {
    it('gives owners and editors every action but go-live approval', async () => {
      await expect(authorizer.permissions(as('owner'), workflow('wf_private', false))).resolves.toEqual(WORKFLOW_EDIT);
      await expect(authorizer.permissions(as('editor'), workflow('wf_private', false))).resolves.toEqual(WORKFLOW_EDIT);
    });

    it('lets a viewer read the workflow and its runs, and nothing else', async () => {
      await expect(authorizer.permissions(as('viewer'), workflow('wf_private', false))).resolves.toEqual([
        'workflow:read',
        'execution:read',
      ]);
    });

    it('hides a private workflow from someone with no role', async () => {
      await expect(authorizer.permissions(as('stranger'), workflow('wf_private', false))).resolves.toEqual([]);
    });

    it('makes everyone in the workspace a viewer of a public workflow', async () => {
      await expect(authorizer.permissions(as('stranger'), workflow('wf_public', true))).resolves.toEqual([
        'workflow:read',
        'execution:read',
      ]);
    });

    it('denies a workflow in another workspace whatever role is held', async () => {
      await expect(authorizer.permissions(as('owner'), workflow('wf_private', false, 'ws_b'))).resolves.toEqual([]);
    });

    it('withholds go-live approval from viewers, public or granted, and from the top level', async () => {
      const notApprove = expect.not.arrayContaining(['workflow:approve']);
      await expect(authorizer.permissions(as('viewer'), workflow('wf_private', false))).resolves.toEqual(notApprove);
      await expect(authorizer.permissions(as('stranger'), workflow('wf_public', true))).resolves.toEqual(notApprove);
      await expect(authorizer.permissions(as('owner'), { type: 'root' })).resolves.toEqual(notApprove);
    });

    it('gives go-live approval to WORKFLOWS ADMIN, on a workflow they can see', async () => {
      await expect(authorizer.permissions(as('admin_editor'), workflow('wf_private', false))).resolves.toEqual([
        ...WORKFLOW_EDIT,
        'workflow:approve',
      ]);
      await expect(authorizer.permissions(as('admin_stranger'), workflow('wf_public', true))).resolves.toEqual([
        'workflow:read',
        'execution:read',
        'workflow:approve',
      ]);
      await expect(authorizer.permissions(as('admin_stranger'), { type: 'root' })).resolves.toEqual(
        expect.arrayContaining(['workflow:approve']),
      );
      // Never on a workflow they own: someone else approves it.
      await expect(authorizer.permissions(as('admin_owner'), workflow('wf_private', false))).resolves.toEqual(WORKFLOW_EDIT);
      await expect(authorizer.permissions(as('admin_owner'), { type: 'root' })).resolves.toEqual(
        expect.arrayContaining(['workflow:approve']),
      );
      // A private workflow they hold no role on stays hidden, approval or not.
      await expect(authorizer.permissions(as('admin_stranger'), workflow('wf_private', false))).resolves.toEqual([]);
    });
  });

  describe('people: folders', () => {
    it('follows the role on the folder, or viewer when it is public', async () => {
      const editorActions = await authorizer.permissions(as('editor'), folder('fd_private', false));
      expect(editorActions).toEqual(expect.arrayContaining(['folder:read', 'folder:share', 'workflow:create']));
      await expect(authorizer.permissions(as('stranger'), folder('fd_private', false))).resolves.toEqual([]);
      await expect(authorizer.permissions(as('stranger'), folder('fd_public', true))).resolves.toEqual(['folder:read']);
    });
  });

  describe('people: runs and gates follow the run’s workflow', () => {
    it('gives editors every run action, viewers read, strangers nothing', async () => {
      await expect(authorizer.permissions(as('editor'), execution('ex_private'))).resolves.toEqual(EXECUTION_ACTIONS);
      await expect(authorizer.permissions(as('viewer'), execution('ex_private'))).resolves.toEqual(['execution:read']);
      await expect(authorizer.permissions(as('stranger'), execution('ex_private'))).resolves.toEqual([]);
      await expect(authorizer.permissions(as('stranger'), execution('ex_public'))).resolves.toEqual(['execution:read']);
    });

    it('lets owners and editors answer a gate; viewers only read it', async () => {
      await expect(authorizer.permissions(as('owner'), gate('ex_private'))).resolves.toEqual(EXECUTION_ACTIONS);
      await expect(authorizer.permissions(as('viewer'), gate('ex_private'))).resolves.toEqual(['execution:read']);
      await expect(authorizer.permissions(as('stranger'), gate('ex_public'))).resolves.toEqual(['execution:read']);
      await expect(authorizer.permissions(as('stranger'), gate('ex_private'))).resolves.toEqual([]);
    });

    it('denies a run in another workspace, or one that does not exist', async () => {
      await expect(authorizer.permissions(as('owner'), execution('ex_other_ws'))).resolves.toEqual([]);
      await expect(authorizer.permissions(as('owner'), execution('ex_gone'))).resolves.toEqual([]);
    });
  });

  describe('step approvers (named on a Wait for human step)', () => {
    it('may answer their step and read its run without a role on the workflow', async () => {
      await expect(authorizer.permissions(as('approver'), gate('ex_private'))).resolves.toEqual(EXECUTION_ACTIONS);
      await expect(authorizer.permissions(as('approver'), execution('ex_private'))).resolves.toEqual(['execution:read']);
      await expect(authorizer.permissions(as('approver'), workflow('wf_private', false))).resolves.toEqual([]);
    });

    it('named as a viewer: may read the run, not answer', async () => {
      await expect(authorizer.permissions(as('cc'), gate('ex_private'))).resolves.toEqual([]);
      await expect(authorizer.permissions(as('cc'), execution('ex_private'))).resolves.toEqual(['execution:read']);
    });

    it('named on another step: may read the run, not answer this step', async () => {
      await expect(authorizer.permissions(as('other_step'), gate('ex_private'))).resolves.toEqual([]);
      await expect(authorizer.permissions(as('other_step'), execution('ex_private'))).resolves.toEqual(['execution:read']);
    });
  });

  describe('app bot users keep the access they had before roles', () => {
    it.each(['app_bot', 'claw_bot'])('%s can run a private workflow it holds no role on', async (bot) => {
      await expect(authorizer.permissions(as(bot), workflow('wf_private', false))).resolves.toEqual(WORKFLOW_BOT);
      await expect(authorizer.permissions(as(bot), execution('ex_private'))).resolves.toEqual(EXECUTION_ACTIONS);
      await expect(authorizer.permissions(as(bot), gate('ex_private'))).resolves.toEqual(['execution:approve']);
    });

    it('is still kept inside its workspace', async () => {
      await expect(authorizer.permissions(as('app_bot'), workflow('wf_b', false, 'ws_b'))).resolves.toEqual([]);
      await expect(authorizer.permissions(as('app_bot'), execution('ex_other_ws'))).resolves.toEqual([]);
    });

    it('sees the whole workspace in lists', async () => {
      await expect(authorizer.visibleFilter(as('app_bot'), 'workflow')).resolves.toEqual({
        workspaceId: 'ws_a',
        userId: 'app_bot',
        unrestricted: true,
      });
      await expect(authorizer.visibleFilter(as('viewer'), 'workflow')).resolves.toEqual({
        workspaceId: 'ws_a',
        userId: 'viewer',
        unrestricted: false,
      });
    });
  });

  describe('credentials: hidden without a role', () => {
    const FULL = ['credential:read', 'credential:manage'];

    it('lets owners and editors use and manage one, viewers only use it, others nothing', async () => {
      await expect(authorizer.permissions(as('owner'), credential('prod-token', false))).resolves.toEqual(FULL);
      await expect(authorizer.permissions(as('editor'), credential('prod-token', false))).resolves.toEqual(FULL);
      await expect(authorizer.permissions(as('viewer'), credential('prod-token', false))).resolves.toEqual(['credential:read']);
      await expect(authorizer.permissions(as('stranger'), credential('prod-token', false))).resolves.toEqual([]);
    });

    it('lets anyone use a public one, but not manage it', async () => {
      await expect(authorizer.permissions(as('stranger'), credential('shared-key', true))).resolves.toEqual(['credential:read']);
    });

    it('lets workspace admins and app bots manage every credential', async () => {
      await expect(authorizer.permissions(as('admin_stranger'), credential('prod-token', false))).resolves.toEqual(FULL);
      await expect(authorizer.permissions(as('app_bot'), credential('prod-token', false))).resolves.toEqual(FULL);
    });

    it('denies a credential of another workspace, whatever is held on a credential of the same name there', async () => {
      await expect(authorizer.permissions(as('stranger'), credential('prod-token', false, 'ws_b'))).resolves.toEqual([]);
      await expect(authorizer.permissions(as('admin_stranger'), credential('prod-token', false, 'ws_b'))).resolves.toEqual([]);
    });

    it('lists every credential for an admin or bot, and narrows it for everyone else', async () => {
      await expect(authorizer.visibleFilter(as('admin_stranger'), 'credential')).resolves.toMatchObject({ unrestricted: true });
      await expect(authorizer.visibleFilter(as('app_bot'), 'credential')).resolves.toMatchObject({ unrestricted: true });
      await expect(authorizer.visibleFilter(as('viewer'), 'credential')).resolves.toMatchObject({ unrestricted: false });
      // An admin's workflow list stays narrowed: being an admin is about credentials and approval only.
      await expect(authorizer.visibleFilter(as('admin_stranger'), 'workflow')).resolves.toMatchObject({ unrestricted: false });
    });
  });

  it('lets the author of a template and workspace admins manage it, and the rest of its workspace use it', async () => {
    const template = (workspaceId: string) =>
      ({ type: 'template', id: 't1', record: { attributes: { workspaceId, createdByUserId: 'editor' } } }) as unknown as ResourceRef;
    await expect(authorizer.permissions(as('editor'), template('ws_a'))).resolves.toEqual(['template:read', 'template:manage']);
    await expect(authorizer.permissions(as('admin_stranger'), template('ws_a'))).resolves.toEqual(['template:read', 'template:manage']);
    await expect(authorizer.permissions(as('viewer'), template('ws_a'))).resolves.toEqual(['template:read']);
    await expect(authorizer.permissions(as('editor'), template('ws_b'))).resolves.toEqual([]);
  });

  it('decides a mixed page in one batch', async () => {
    const refs = [workflow('wf_private', false), workflow('wf_public', true), execution('ex_private')];
    await expect(authorizer.permissionsBatch(as('viewer'), refs)).resolves.toEqual([
      ['workflow:read', 'execution:read'],
      ['workflow:read', 'execution:read'],
      ['execution:read'],
    ]);
  });
});
