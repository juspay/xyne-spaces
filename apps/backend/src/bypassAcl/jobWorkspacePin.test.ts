// The pin lives in database/tenant/context.ts; it is tested through these wrappers, the only way in (the ACL
// bypass guard keeps the context primitives inside bypassAcl/).
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

import type { Request } from 'express';
import { asService, asSystem, inWorkspace } from './base';
import { currentWorkspaceId, getContextOrNull, runInRequestContext } from '@/database/tenant/context';
import { JobWorkspaceError, runWithJobWorkspace } from '@/database/tenant/jobWorkspace';

const inJob = <T>(fn: () => T): T => runWithJobWorkspace({ queue: 'notify', workspaceId: 'ws1' }, fn);
const scope = (workspaceId: string) => ({ userId: 'u1', workspaceId });
const requestOf = (workspaceId: string) => ({ user: { id: 'u1', workspaceId } }) as unknown as Request;

describe("a job's workspace pin", () => {
  it('refuses a scope for another workspace, naming the queue and both workspaces', async () => {
    await expect(inJob(() => inWorkspace(['Ticket'], 'test', scope('ws2'), async () => 1))).rejects.toBeInstanceOf(JobWorkspaceError);
    await expect(inJob(() => asService(['Ticket'], 'test', 'svc', 'ws2', async () => 1))).rejects.toThrow(/notify.*ws1.*ws2/);
  });

  it("allows the job's own workspace", async () => {
    await expect(inJob(() => inWorkspace(['Ticket'], 'test', scope('ws1'), async () => currentWorkspaceId()))).resolves.toBe('ws1');
    await expect(inJob(() => asService(['Ticket'], 'test', 'svc', 'ws1', async () => currentWorkspaceId()))).resolves.toBe('ws1');
  });

  it('allows another workspace inside asSystem, and in scopes nested in it', async () => {
    const crossed = inJob(() =>
      asSystem(['Ticket'], 'test', () =>
        inWorkspace(['Ticket'], 'test', scope('ws2'), async () => {
          const inner = await asService(['Ticket'], 'test', 'svc', 'ws3', async () => currentWorkspaceId());
          return [currentWorkspaceId(), inner];
        }),
      ),
    );
    await expect(crossed).resolves.toEqual(['ws2', 'ws3']);
  });

  it("checks a request context's workspace when its user resolves", () => {
    expect(() => inJob(() => runInRequestContext(requestOf('ws2'), () => getContextOrNull()))).toThrow(JobWorkspaceError);
    expect(inJob(() => runInRequestContext(requestOf('ws1'), () => getContextOrNull()))?.workspaceId).toBe('ws1');
  });

  it('pins nothing outside a job, or in a job with no workspace (an org token)', async () => {
    await expect(inWorkspace(['Ticket'], 'test', scope('ws2'), async () => currentWorkspaceId())).resolves.toBe('ws2');
    expect(runInRequestContext(requestOf('ws2'), () => getContextOrNull())?.workspaceId).toBe('ws2');
    await expect(runWithJobWorkspace(undefined, () => asService(['Ticket'], 'test', 'svc', 'ws2', async () => currentWorkspaceId()))).resolves.toBe('ws2');
  });
});
