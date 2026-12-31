// Workflow versions: how the list pages.
const rows = [1, 2, 3].map((version) => ({ workflowId: 'wf', version, status: 'ARCHIVED', title: null, publishedAt: new Date(version), submittedBy: null, rejectReason: null }));
const workflowVersion = {
  findMany: jest.fn(async ({ where, take }: { where: { version?: { lt: number } }; take: number }) =>
    rows.filter((row) => row.version < (where.version?.lt ?? Infinity)).reverse().slice(0, take)
  ),
};
jest.mock('@/database/client', () => ({
  db: {
    get workflowVersion() {
      return workflowVersion;
    },
  },
}));
// The package root is ESM, which jest does not load; nothing here uses what these modules do.
jest.mock(
  '@xyne/workflow-sdk',
  () => ({ ExecutionStatus: {}, GateCategory: {}, WorkflowStatus: {}, VersionStatus: {} }),
  { virtual: true }
);
jest.mock('@/bypassAcl/workflowServices', () => ({}));
jest.mock('@/bypassAcl/appCoreServices', () => ({}));
jest.mock('@/bypassAcl/transactions/adaptersPersistence', () => ({}));
jest.mock('@/automations/types/workflow-adapter', () => ({}));
jest.mock('../encryption/storedRunJson', () => ({}));
jest.mock('../encryption/sealedCredential', () => ({}));
jest.mock('../permissions', () => ({}));
jest.mock('../rolePolicy', () => ({}));
jest.mock('../stepAssignees', () => ({}));

import { PrismaPersistenceAdapter } from './persistence';

const adapter = new PrismaPersistenceAdapter();

it('pages versions newest first, and an unreadable cursor names no page', async () => {
  const first = await adapter.listVersions('wf', { limit: 2 });
  expect(first.items.map((v) => v.version)).toEqual([3, 2]);
  const second = await adapter.listVersions('wf', { limit: 2, cursor: first.nextCursor ?? '' });
  expect(second.items).toEqual([
    { workflowId: 'wf', version: 1, status: 'ARCHIVED', title: null, publishedAt: new Date(1), submittedBy: null, rejectReason: null },
  ]);
  expect(second.nextCursor).toBeUndefined();
  expect(await adapter.listVersions('wf', { limit: 2, cursor: 'junk' })).toEqual({ items: [] });
});
