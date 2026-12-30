// Publishing a workflow's draft: the version, the live definition and the step approvers change together.
const updateVersion = jest.fn(async () => ({ count: 1 }));
const updateWorkflow = jest.fn(async () => ({ count: 1 }));
const deleteApprovers = jest.fn(async () => ({ count: 0 }));
const createApprovers = jest.fn(async () => ({ count: 1 }));
const tx = {
  workflow: { findFirst: async () => ({ workspaceId: 'ws1' }), updateMany: updateWorkflow },
  workflowVersion: { updateMany: updateVersion },
  workflowResourcePermission: { deleteMany: deleteApprovers, createMany: createApprovers },
  user: { findMany: async () => [{ id: 'u1', email: 'a@x.co' }] },
};
jest.mock('../base', () => ({
  transaction: (_models: unknown, _why: unknown, _db: unknown, run: (t: unknown) => unknown) => run(tx),
}));
jest.mock('@/database/client', () => ({ db: {} }));
jest.mock('@/workflowsV2/utils', () => ({ versionColumns: (v: unknown) => v }));
jest.mock('@xyne/shared', () => ({ UserType: { USER: 'USER' } }));
jest.mock('@/workflowsV2/constants', () => ({ WORKFLOWS_TYPE: 'Workflow' }));
jest.mock('@/workflowsV2/permissions', () => ({
  APPROVAL_STEP: 'approvalStep',
  gateKey: (workflowId: string, stepId: string) => `${workflowId}:${stepId}`,
}));

import { publishWorkflowVersionTx } from './adaptersPersistence';

const config = JSON.stringify({ trigger: { type: 'MANUAL' }, steps: [{ id: 'gate' }, { id: 'if', branches: [{ steps: [{ id: 'inner' }] }] }] });
const version = { workflowId: 'wf', version: 2, title: 'T', config, publishedAt: 5, submittedAt: null, events: [], revision: 4 };
const publish = () =>
  publishWorkflowVersionTx({}, version, 3, { context: config }, new Map([['gate', ['a@x.co']]]));

beforeEach(() => jest.clearAllMocks());

it('publishes the draft it was given, and leaves the approvers of steps it no longer has', async () => {
  expect(await publish()).toBe(true);
  expect(updateVersion).toHaveBeenCalledWith(
    expect.objectContaining({ where: { workspaceId: 'ws1', workflowId: 'wf', version: 2, publishedAt: null, revision: 3 } }),
  );
  expect(updateWorkflow).toHaveBeenCalledWith(expect.objectContaining({ data: { context: config } }));
  // Only this version's steps are replaced: a run waiting on an older one keeps its approvers.
  expect(deleteApprovers).toHaveBeenCalledWith({
    where: { workspaceId: 'ws1', resourceType: 'approvalStep', resourceId: { in: ['wf:gate', 'wf:if', 'wf:inner'] } },
  });
  expect(createApprovers).toHaveBeenCalledWith(
    expect.objectContaining({ data: [expect.objectContaining({ userId: 'u1', resourceId: 'wf:gate' })] }),
  );
});

it('changes nothing when the draft was edited or published meanwhile', async () => {
  updateVersion.mockResolvedValueOnce({ count: 0 });
  expect(await publish()).toBe(false);
  expect(updateWorkflow).not.toHaveBeenCalled();
  expect(deleteApprovers).not.toHaveBeenCalled();
});
