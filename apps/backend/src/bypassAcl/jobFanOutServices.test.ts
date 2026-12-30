const scopes: string[] = [];
let current: string | undefined;

jest.mock('@/database/client', () => ({ db: {} }));
jest.mock('./base', () => ({
  asSystem: jest.fn(),
  asService: jest.fn(async (_tables: unknown, _reason: string, _actor: string, workspaceId: string, fn: () => Promise<unknown>) => {
    current = workspaceId;
    try {
      return await fn();
    } finally {
      current = undefined;
    }
  }),
}));
jest.mock('./tenantUtils', () => ({
  forEachWorkspace: jest.fn(async (_tables: unknown, _reason: string, _actor: string, fn: (workspaceId: string) => Promise<unknown>) => {
    const results: unknown[] = [];
    for (const workspaceId of ['ws1', 'ws2', 'ws3']) {
      current = workspaceId;
      try {
        results.push(await fn(workspaceId));
      } finally {
        current = undefined;
      }
    }
    return results;
  }),
}));

import type Bull from 'bull';
import { addJobInEveryWorkspace, addJobInWorkspace } from './jobFanOutServices';

const add = jest.fn(async (...args: unknown[]) => {
  scopes.push(current ?? 'none');
  return args;
});
const queue = { add } as unknown as Bull.Queue;

beforeEach(() => {
  add.mockClear();
  scopes.length = 0;
});

describe('job fan-out', () => {
  it("queues one job from the workspace's scope, named or not", async () => {
    await addJobInWorkspace(queue, 'sweep', 'ws1', 'test', { name: 'run', data: { a: 1 }, opts: { jobId: 'j1' } });
    expect(add).toHaveBeenLastCalledWith('run', { a: 1 }, { jobId: 'j1' });
    await addJobInWorkspace(queue, 'sweep', 'ws2', 'test', { data: { b: 2 } });
    expect(add).toHaveBeenLastCalledWith({ b: 2 }, undefined);
    expect(scopes).toEqual(['ws1', 'ws2']);
  });

  it('queues one job per workspace from its scope, skipping workspaces with none', async () => {
    const queued = await addJobInEveryWorkspace(queue, 'sweep', 'test', (workspaceId) =>
      workspaceId === 'ws2' ? null : { name: 'run', data: { workspaceId } },
    );
    expect(queued).toBe(2);
    expect(add.mock.calls).toEqual([
      ['run', { workspaceId: 'ws1' }, undefined],
      ['run', { workspaceId: 'ws3' }, undefined],
    ]);
    expect(scopes).toEqual(['ws1', 'ws3']);
  });
});
