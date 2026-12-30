// Workflow versions: how one is stored over another, and how the list pages. The table is a Map keyed as its primary key is.
type Row = { workspaceId: string; workflowId: string; version: number; title: string | null; config: string; publishedAt: Date | null };
const rows = new Map<number, Row>();
/** Runs once, just before a version is inserted: another save getting in first. */
let meanwhile: (() => void) | undefined;

const workflowVersion = {
  findMany: jest.fn(async ({ where, take }: { where: { publishedAt: { not: null }; version?: { lt: number } }; take: number }) =>
    [...rows.values()]
      .filter((row) => row.publishedAt !== null && row.version < (where.version?.lt ?? Infinity))
      .sort((a, b) => b.version - a.version)
      .slice(0, take)
  ),
  updateMany: jest.fn(async ({ where, data }: { where: { version: number; publishedAt: null }; data: Partial<Row> }) => {
    const row = rows.get(where.version);
    if (!row || row.publishedAt !== null) return { count: 0 };
    Object.assign(row, data);
    return { count: 1 };
  }),
  createMany: jest.fn(async ({ data: [row] }: { data: [Row] }) => {
    meanwhile?.();
    meanwhile = undefined;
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
const put = (version: number, config: string, publishedAt: number | null = null) =>
  adapter.putWorkflowVersion({ workflowId: 'wf', version, title: null, config, publishedAt });
const theirs = (publishedAt: Date | null): Row => ({ workspaceId: 'ws1', workflowId: 'wf', version: 2, title: null, config: 'theirs', publishedAt });

beforeEach(() => {
  rows.clear();
  meanwhile = undefined;
});

describe('putWorkflowVersion', () => {
  it("inserts a version under the workflow's own workspace, and overwrites it until it is published", async () => {
    expect(await put(1, 'a')).toBe(true);
    expect(await put(1, 'b', 5)).toBe(true);
    expect(rows.get(1)).toMatchObject({ workspaceId: 'ws1', config: 'b', publishedAt: new Date(5) });
    expect(await put(1, 'c')).toBe(false);
    expect(rows.get(1)?.config).toBe('b');
  });

  it('overwrites a draft another save inserted first, but not one published first', async () => {
    meanwhile = () => rows.set(2, theirs(null));
    expect(await put(2, 'mine')).toBe(true);
    expect(rows.get(2)?.config).toBe('mine');
    rows.clear();
    meanwhile = () => rows.set(2, theirs(new Date()));
    expect(await put(2, 'mine')).toBe(false);
    expect(rows.get(2)?.config).toBe('theirs');
  });

  it('refuses a workflow the caller cannot reach', async () => {
    findWorkflow.mockResolvedValueOnce(null);
    await expect(put(1, 'a')).rejects.toThrow('found no workflow wf');
    expect(rows.size).toBe(0);
  });
});

describe('listWorkflowVersions', () => {
  it('pages the published ones newest first, and an unreadable cursor names no page', async () => {
    for (const version of [1, 2, 3]) await put(version, 'x', version);
    await put(4, 'draft');
    const first = await adapter.listWorkflowVersions('wf', { limit: 2 });
    expect(first.items.map((v) => v.version)).toEqual([3, 2]);
    const second = await adapter.listWorkflowVersions('wf', { limit: 2, cursor: first.nextCursor ?? '' });
    expect(second.items).toEqual([{ workflowId: 'wf', version: 1, title: null, publishedAt: 1 }]);
    expect(second.nextCursor).toBeUndefined();
    expect(await adapter.listWorkflowVersions('wf', { limit: 2, cursor: 'junk' })).toEqual({ items: [] });
  });
});
