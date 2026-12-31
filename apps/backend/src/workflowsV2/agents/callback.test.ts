import { redactSensitiveUrl } from '@/utils/redact';
import { workflowAgentRuns } from './agent-runs';
import { handleWorkflowClawCallback } from './callback';

const mockStore = new Map<string, string>();
const mockResume = jest.fn();

jest.mock('@/services/redisService', () => ({
  redisService: {
    set: async (key: string, value: string) => void mockStore.set(key, value),
    get: async (key: string) => mockStore.get(key) ?? null,
    // Stands in for the store's compare-and-delete script.
    getClient: () => ({
      eval: async (_script: string, _keys: number, key: string, value: string) =>
        mockStore.get(key) === value && mockStore.delete(key) ? 1 : 0,
    }),
  },
}));
jest.mock('@/bypassAcl/workflowServices', () => ({
  findWorkflowExecutionForCallback: async () => ({ workspaceId: 'ws-1', createdBy: null }),
}));
jest.mock('@/bypassAcl/userServices', () => ({ getUserIdentityData: jest.fn(), identityRequest: jest.fn() }));
jest.mock('@/bypassAcl/workflowOperations', () => ({ resumeWorkflowClawCallback: (...args: unknown[]) => mockResume(...args) }));
jest.mock('@/database/client', () => ({ db: {} }));
jest.mock('@/database/tenant/context', () => ({ runInRequestContext: jest.fn() }));
jest.mock('@/workflowsV2/constants', () => ({ WORKFLOWS_TYPE: 'workflows' }));
jest.mock('@/framework/api', () => ({
  ContractError: class ContractError extends Error {
    constructor(readonly status: number, readonly body: unknown) {
      super('contract error');
    }
  },
}));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const result = { status: 'completed', result: 'done' };
const send = (runId: string | undefined, { executionId = 'exec-1', nodePath = 'a/b#0' } = {}) =>
  handleWorkflowClawCallback({ executionId }, { ...(runId ? { runId } : {}), nodePath, attempt: '0', workspaceId: 'ws-1' }, result);

beforeEach(() => {
  mockStore.clear();
  mockResume.mockReset().mockResolvedValue({ kind: 'resumed' });
});

it('resumes the step with the result of its dispatched run, once', async () => {
  const runId = await workflowAgentRuns.register('exec-1', 'a/b#0');
  await expect(send(runId)).resolves.toEqual({ success: true });
  await expect(send(runId)).resolves.toEqual({ success: true, ignored: 'not a waiting run' });
  expect(mockResume).toHaveBeenCalledTimes(1);
  expect(mockResume.mock.calls[0].slice(1)).toEqual(['exec-1', 'a/b#0', 0, undefined, result]);
});

it.each([
  ['a missing run id', undefined, {}],
  ['an unknown run id', 'unknown', {}],
  ['another execution', 'own', { executionId: 'exec-2' }],
  ['another node', 'own', { nodePath: 'a/c#0' }],
])('ignores %s', async (_name, id, target) => {
  const own = await workflowAgentRuns.register('exec-1', 'a/b#0');
  await expect(send(id === 'own' ? own : id, target)).resolves.toMatchObject({ ignored: 'not a waiting run' });
  expect(mockResume).not.toHaveBeenCalled();
});

it.each([
  ['ignored', () => mockResume.mockResolvedValueOnce({ kind: 'ignored', reason: 'gate not open' })],
  ['failed', () => mockResume.mockRejectedValueOnce(new Error('db down'))],
])('leaves the run waiting when the resume is %s', async (_name, arrange) => {
  const runId = await workflowAgentRuns.register('exec-1', 'a/b#0');
  arrange();
  await send(runId).catch((err: unknown) => expect(err).toMatchObject({ status: 500 }));
  await expect(send(runId)).resolves.toEqual({ success: true });
});

it('keeps the run id out of logged URLs', () => {
  const url = '/api/internal/workflows-v2/claw-callback/exec-1';
  expect(redactSensitiveUrl(`${url}?runId=abc&nodePath=x`)).toBe(`${url}?runId=[REDACTED]&nodePath=x`);
});
