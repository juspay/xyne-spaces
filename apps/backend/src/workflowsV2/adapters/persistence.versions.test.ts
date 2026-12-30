// Workflow versions: how one is stored over another, and how the list pages. The table is a Map keyed as its primary key is.
type Row = { workspaceId: string; workflowId: string; version: number; title: string | null; config: string; publishedAt: Date | null; submittedAt: Date | null; events: string; revision: number };
const rows = new Map<number, Row>();

const workflowVersion = {
  findMany: jest.fn(async ({ where, take }: { where: { publishedAt: { not: null }; version?: { lt: number } }; take: number }) =>
    [...rows.values()]
      .filter((row) => row.publishedAt !== null && row.version < (where.version?.lt ?? Infinity))
      .sort((a, b) => b.version - a.version)
      .slice(0, take)
  ),
  updateMany: jest.fn(async ({ where, data }: { where: { version: number; publishedAt: null; revision: number }; data: Partial<Row> }) => {
    const row = rows.get(where.version);
    if (!row || row.publishedAt !== null || row.revision !== where.revision) return { count: 0 };
    Object.assign(row, data);
    return { count: 1 };
  }),
  createMany: jest.fn(async ({ data: [row] }: { data: [Row] }) => {
    if (rows.has(row.version)) return { count: 0 };
    rows.set(row.version, row);
    return { count: 1 };
  }),
};
const findWorkflow = jest.fn(async (): Promise<{ workspaceId: string } | null> => ({ workspaceId: 'ws1' }));
jest.mock('@/database/client', () => ({
  db: {
    get workflowVersion() {
      return workflowVersion;
    },
    workflow: { findFirst: () => findWorkflow() },
  },
}));
// The package root is ESM, which jest does not load; nothing here uses what these modules do.
jest.mock(
  '@xyne/workflow-sdk',
  () => ({ ExecutionStatus: {}, GateCategory: {}, WorkflowStatus: {} }),
  { virtual: true }
);
jest.mock('@/bypassAcl/workflowServices', () => ({}));
jest.mock('@/bypassAcl/transactions/adaptersPersistence', () => ({}));
jest.mock('@/automations/types/workflow-adapter', () => ({}));
jest.mock('../encryption/storedRunJson', () => ({}));
jest.mock('../encryption/sealedCredential', () => ({}));
jest.mock('../permissions', () => ({}));
jest.mock('../rolePolicy', () => ({}));
jest.mock('../stepAssignees', () => ({}));

import { PrismaPersistenceAdapter } from './persistence';

const adapter = new PrismaPersistenceAdapter();
const put = (version: number, revision: number, replaces: number | null, publishedAt: number | null = null) =>
  adapter.putWorkflowVersion(
    { workflowId: 'wf', version, title: null, config: `r${revision}`, publishedAt, submittedAt: null, events: [], revision },
    replaces,
  );

beforeEach(() => {
  rows.clear();
});

describe('putWorkflowVersion', () => {
  it("inserts a version once, under the workflow's own workspace", async () => {
    expect(await put(1, 1, null)).toBe(true);
    expect(await put(1, 9, null)).toBe(false);
    expect(rows.get(1)).toMatchObject({ workspaceId: 'ws1', config: 'r1', events: '[]' });
  });

  it('overwrites only the revision it was read at, and never a published version', async () => {
    await put(1, 1, null);
    expect(await put(1, 2, 1)).toBe(true);
    expect(await put(1, 2, 1)).toBe(false);
    expect(await put(1, 3, 2, 5)).toBe(true);
    expect(await put(1, 4, 3)).toBe(false);
    expect(rows.get(1)).toMatchObject({ config: 'r3', publishedAt: new Date(5) });
  });

  it('refuses a workflow the caller cannot reach', async () => {
    findWorkflow.mockResolvedValueOnce(null);
    await expect(put(1, 1, null)).rejects.toThrow('found no workflow wf');
    expect(rows.size).toBe(0);
  });
});

describe('listWorkflowVersions', () => {
  it('pages the published ones newest first, and an unreadable cursor names no page', async () => {
    for (const version of [1, 2, 3]) await put(version, 1, null, version);
    await put(4, 1, null);
    const first = await adapter.listWorkflowVersions('wf', { limit: 2 });
    expect(first.items.map((v) => v.version)).toEqual([3, 2]);
    const second = await adapter.listWorkflowVersions('wf', { limit: 2, cursor: first.nextCursor ?? '' });
    expect(second.items).toEqual([
      { workflowId: 'wf', version: 1, title: null, publishedAt: 1, submittedAt: null, events: [], revision: 1 },
    ]);
    expect(second.nextCursor).toBeUndefined();
    expect(await adapter.listWorkflowVersions('wf', { limit: 2, cursor: 'junk' })).toEqual({ items: [] });
  });
});
