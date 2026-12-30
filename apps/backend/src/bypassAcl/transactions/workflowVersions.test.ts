// A workflow's versions: what a save, a decision and a publish write, and that a version changed since it was read is
// left alone. The table is one row, the newest version, with whether another is live.
type Row = { workflowId: string; version: number; status: string; title: string | null; config: string };
let newest: Row | null;
let live: { version: number } | null;
const versionWrites: unknown[] = [];
const updateWorkflow = jest.fn(async (_: unknown) => ({ count: 1 }));
const deleteApprovers = jest.fn(async (_: unknown) => ({ count: 0 }));
const createApprovers = jest.fn(async (_: unknown) => ({ count: 1 }));
let waitingOnOlder: { id: string } | null;
const tx = {
  workflowExecution: { findFirst: async () => waitingOnOlder },
  workflow: { findFirst: async () => ({ workspaceId: 'ws1' }), updateMany: updateWorkflow },
  workflowVersion: {
    findFirst: async ({ orderBy }: { orderBy?: unknown }) => (orderBy ? newest : live),
    create: async ({ data }: { data: unknown }) => versionWrites.push(['create', data]),
    update: async ({ where, data }: { where: { workflowId_version: { version: number } }; data: unknown }) =>
      versionWrites.push(['update', where.workflowId_version.version, data]),
    updateMany: async ({ where, data }: { where: { version?: number; status: string }; data: unknown }) => {
      if (where.version !== undefined && newest?.status !== where.status) return { count: 0 };
      versionWrites.push(['all', where.status, data]);
      return { count: 1 };
    },
  },
  workflowResourcePermission: {
    findMany: async () => [{ resourceId: 'wf:gate' }, { resourceId: 'wf:removed' }],
    deleteMany: deleteApprovers,
    createMany: createApprovers,
  },
  user: { findMany: async () => [{ id: 'u1', email: 'a@x.co' }] },
};
jest.mock('../base', () => ({
  transaction: (_models: unknown, _why: unknown, _db: unknown, run: (t: unknown) => unknown) => run(tx),
}));
jest.mock('@/database/client', () => ({ db: {} }));
// The package root is ESM, which jest does not load.
jest.mock(
  '@xyne/workflow-sdk',
  () => ({
    VersionStatus: { DRAFT: 'DRAFT', PENDING_APPROVAL: 'PENDING_APPROVAL', REJECTED: 'REJECTED', ACTIVE: 'ACTIVE', ARCHIVED: 'ARCHIVED' },
  }),
  { virtual: true }
);
jest.mock('@xyne/shared', () => ({ UserType: { USER: 'USER' } }));
jest.mock('@/workflowsV2/utils', () => ({ isEditable: (status: string) => status !== 'ACTIVE' && status !== 'ARCHIVED' }));
jest.mock('@/workflowsV2/constants', () => ({ WORKFLOWS_TYPE: 'Workflow', TERMINAL_EXECUTION_STATUSES: [] }));
jest.mock('@/workflowsV2/permissions', () => ({
  APPROVAL_STEP: 'approvalStep',
  gateKey: (workflowId: string, stepId: string) => `${workflowId}:${stepId}`,
}));

import { publishVersionTx, saveDraftVersionTx, setVersionStatusTx } from './adaptersPersistence';

const config = JSON.stringify({ trigger: { type: 'MANUAL' }, steps: [{ id: 'gate' }, { id: 'if', branches: [{ steps: [{ id: 'inner' }] }] }] });
const approvers = new Map([['gate', ['a@x.co']]]);
const row = (change: Partial<Row> = {}): Row => ({ workflowId: 'wf', version: 2, status: 'DRAFT', title: null, config, ...change });
const publish = () => publishVersionTx('wf', {}, 2, 'T', () => approvers);
const save = () => saveDraftVersionTx('wf', {}, {}, 'new', approvers);
const submit = () => setVersionStatusTx('wf', {}, 2, 'DRAFT', 'PENDING_APPROVAL', { submittedBy: 'ann' });

beforeEach(() => {
  jest.clearAllMocks();
  versionWrites.length = 0;
  waitingOnOlder = { id: 'e1' };
  newest = row();
  live = { version: 1 };
});

it('publishes the version it was given after archiving the live one, and leaves the approvers of steps it no longer has', async () => {
  expect(await publish()).toBe(true);
  expect(versionWrites).toEqual([
    ['all', 'ACTIVE', { status: 'ARCHIVED' }],
    ['update', 2, { status: 'ACTIVE', title: 'T', publishedAt: expect.any(Date) }],
  ]);
  // Only this version's steps are replaced: a run waiting on an older one keeps its approvers.
  expect(deleteApprovers).toHaveBeenCalledWith({
    where: { workspaceId: 'ws1', resourceType: 'approvalStep', resourceId: { in: ['wf:gate'] } },
  });
  expect(createApprovers).toHaveBeenCalledWith(
    expect.objectContaining({ data: [expect.objectContaining({ userId: 'u1', resourceId: 'wf:gate' })] }),
  );
});

it('drops the approvers of removed steps when no run waits on an older version', async () => {
  waitingOnOlder = null;
  await publish();
  expect(deleteApprovers).toHaveBeenCalledWith({ where: { workspaceId: 'ws1', resourceType: 'approvalStep', resourceId: { startsWith: 'wf:' } } });
});

it('submits a draft, and changes nothing when it was published or submitted since it was read', async () => {
  expect(await submit()).toBe(true);
  expect(versionWrites).toEqual([['all', 'DRAFT', { status: 'PENDING_APPROVAL', submittedBy: 'ann' }]]);
  versionWrites.length = 0;
  newest = row({ status: 'ACTIVE' });
  expect(await publish()).toBe(false);
  expect(await submit()).toBe(false);
  expect(versionWrites).toEqual([]);
  expect(deleteApprovers).not.toHaveBeenCalled();
});

it('saves over the editable version, taking it back from review, without touching the live approvers', async () => {
  newest = row({ status: 'PENDING_APPROVAL' });
  await save();
  expect(versionWrites).toEqual([['update', 2, { status: 'DRAFT', config: 'new', submittedBy: null, rejectReason: null }]]);
  expect(deleteApprovers).not.toHaveBeenCalled();
});

it('starts the next version after a published one, and keeps approvers with the draft while nothing is live', async () => {
  newest = row({ status: 'ACTIVE' });
  await save();
  expect(versionWrites).toEqual([['create', expect.objectContaining({ workspaceId: 'ws1', version: 3, status: 'DRAFT', config: 'new' })]]);
  newest = row({ version: 1 });
  live = null;
  await save();
  expect(deleteApprovers).toHaveBeenCalledTimes(1);
});
