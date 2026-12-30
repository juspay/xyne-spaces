// A workflow's versions: what a save, a decision and a publish write, and that a version changed since it was read is
// left alone. The table is one row, the newest version, with whether another is live.
type Row = { workflowId: string; version: number; status: string; title: string | null; config: string; events: string; revision: number };
let newest: Row | null;
let live: { version: number } | null;
const versionWrites: unknown[] = [];
const updateWorkflow = jest.fn(async (_: unknown) => ({ count: 1 }));
const deleteApprovers = jest.fn(async (_: unknown) => ({ count: 0 }));
const createApprovers = jest.fn(async (_: unknown) => ({ count: 1 }));
const tx = {
  workflow: { findFirst: async () => ({ workspaceId: 'ws1' }), updateMany: updateWorkflow },
  workflowVersion: {
    findFirst: async ({ orderBy }: { orderBy?: unknown }) => (orderBy ? newest : live),
    create: async ({ data }: { data: unknown }) => versionWrites.push(['create', data]),
    update: async ({ where, data }: { where: { workflowId_version: { version: number } }; data: unknown }) =>
      versionWrites.push(['update', where.workflowId_version.version, data]),
    updateMany: async ({ where, data }: { where: { status: string }; data: unknown }) => versionWrites.push(['all', where.status, data]),
  },
  workflowResourcePermission: { deleteMany: deleteApprovers, createMany: createApprovers },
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
    isEditableVersion: (status: string) => ['DRAFT', 'PENDING_APPROVAL', 'REJECTED'].includes(status),
  }),
  { virtual: true }
);
jest.mock('@xyne/shared', () => ({ UserType: { USER: 'USER' } }));
jest.mock('@/workflowsV2/constants', () => ({ WORKFLOWS_TYPE: 'Workflow' }));
jest.mock('@/workflowsV2/permissions', () => ({
  APPROVAL_STEP: 'approvalStep',
  gateKey: (workflowId: string, stepId: string) => `${workflowId}:${stepId}`,
}));

import { publishVersionTx, saveDraftVersionTx, setVersionStatusTx } from './adaptersPersistence';

const config = JSON.stringify({ trigger: { type: 'MANUAL' }, steps: [{ id: 'gate' }, { id: 'if', branches: [{ steps: [{ id: 'inner' }] }] }] });
const approvers = new Map([['gate', ['a@x.co']]]);
const event = (kind: string) => ({ kind, at: 1, actor: null }) as never;
const row = (change: Partial<Row> = {}): Row => ({ workflowId: 'wf', version: 2, status: 'DRAFT', title: null, config, events: '[]', revision: 3, ...change });
const publish = (revision = 3) =>
  publishVersionTx('wf', {}, 2, revision, { title: 'T', publishedAt: new Date(5), events: [event('published')], patch: { status: 'ACTIVE' } }, () => approvers);
const save = () => saveDraftVersionTx('wf', {}, {}, { config: 'new', withdrawn: event('withdrawn') }, approvers);

beforeEach(() => {
  jest.clearAllMocks();
  versionWrites.length = 0;
  newest = row();
  live = { version: 1 };
});

it('publishes the version it was given after archiving the live one, and leaves the approvers of steps it no longer has', async () => {
  expect(await publish()).toBe(true);
  expect(versionWrites).toEqual([
    ['all', 'ACTIVE', { status: 'ARCHIVED' }],
    ['update', 2, expect.objectContaining({ status: 'ACTIVE', title: 'T', publishedAt: new Date(5), revision: 4 })],
  ]);
  expect(updateWorkflow).toHaveBeenLastCalledWith(expect.objectContaining({ data: { status: 'ACTIVE' } }));
  // Only this version's steps are replaced: a run waiting on an older one keeps its approvers.
  expect(deleteApprovers).toHaveBeenCalledWith({
    where: { workspaceId: 'ws1', resourceType: 'approvalStep', resourceId: { in: ['wf:gate', 'wf:if', 'wf:inner'] } },
  });
  expect(createApprovers).toHaveBeenCalledWith(
    expect.objectContaining({ data: [expect.objectContaining({ userId: 'u1', resourceId: 'wf:gate' })] }),
  );
});

it('changes no version when it was edited or published since it was read', async () => {
  const submit = () => setVersionStatusTx('wf', {}, 2, 3, { status: 'PENDING_APPROVAL', event: event('submitted') });
  expect(await publish(2)).toBe(false);
  newest = row({ status: 'ACTIVE' });
  expect(await publish()).toBe(false);
  expect(await submit()).toBe(false);
  expect(versionWrites).toEqual([]);
  expect(deleteApprovers).not.toHaveBeenCalled();
});

it('saves over the editable version, taking it back from review, without touching the live approvers', async () => {
  newest = row({ status: 'PENDING_APPROVAL' });
  await save();
  expect(versionWrites).toEqual([['update', 2, { status: 'DRAFT', config: 'new', events: JSON.stringify([{ kind: 'withdrawn', at: 1, actor: null }]), revision: 4 }]]);
  expect(deleteApprovers).not.toHaveBeenCalled();
});

it('starts the next version after a published one, and keeps approvers with the draft while nothing is live', async () => {
  newest = row({ status: 'ACTIVE' });
  await save();
  expect(versionWrites).toEqual([['create', expect.objectContaining({ workspaceId: 'ws1', version: 3, status: 'DRAFT', config: 'new', revision: 1 })]]);
  newest = row({ version: 1 });
  live = null;
  await save();
  expect(deleteApprovers).toHaveBeenCalledTimes(1);
});
