import { redactSensitiveUrl } from '@/utils/redact';
import { randomBytes } from 'node:crypto';
import { UnreadableString } from '@xyne/spec';
import { workflowAgentRuns } from './agent-runs';
import { handleWorkflowClawCallback, waitingWorkflowRun } from './callback';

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
      set: async (key: string, value: string) => (mockStore.has(key) ? null : (mockStore.set(key, value), 'OK')),
      del: async (key: string) => mockStore.delete(key),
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
jest.mock('@/workflowsV2/encryption/workflowTransit', () => ({ ...jest.requireActual<object>('@/workflowsV2/encryption/workflowTransit'), workflowTransitRequired: () => true }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const text = `ENC:v1|dek-1|${randomBytes(48).toString('base64')}`;
const result = { status: 'completed', result: UnreadableString.make(text) };
const saved = { status: 'completed', result: text };
const send = (runId: string | undefined, { executionId = 'exec-1', nodePath = 'a/b#0', workspaceId = 'ws-1' } = {}) =>
  handleWorkflowClawCallback({ executionId }, { ...(runId ? { runId } : {}), nodePath, attempt: '0' }, result, workspaceId);

beforeEach(() => {
  mockStore.clear();
  mockResume.mockReset().mockResolvedValue({ kind: 'resumed' });
});

it('resumes the step with the result of its dispatched run, once', async () => {
  const runId = await workflowAgentRuns.registerIn('ws-1', 'exec-1', 'a/b#0', '0', '');
  await expect(send(runId)).resolves.toEqual({ success: true });
  await expect(send(runId)).resolves.toEqual({ success: true, ignored: 'not a waiting run' });
  expect(mockResume).toHaveBeenCalledTimes(1);
  expect(mockResume.mock.calls[0].slice(1)).toEqual(['exec-1', 'a/b#0', 0, undefined, saved]);
});

it('saves a JSON answer with its texts encrypted one by one', async () => {
  const runId = await workflowAgentRuns.registerIn('ws-1', 'exec-1', 'a/b#0', '0', '');
  const resultJson = { decision: text, amount: 500 };
  await handleWorkflowClawCallback({ executionId: 'exec-1' }, { runId, nodePath: 'a/b#0', attempt: '0' }, { status: 'completed', resultJson, filesNotSent: 1 }, 'ws-1');
  expect(mockResume.mock.calls[0][5]).toEqual({ status: 'completed', result: resultJson, filesNotSent: 1 });
});

it('names the workspace of a waiting run, and refuses any other', async () => {
  const runId = await workflowAgentRuns.registerIn('ws-1', 'exec-1', 'a/b#0', '0', '');
  const params = { executionId: 'exec-1' };
  await expect(waitingWorkflowRun({ params, query: { runId, nodePath: 'a/b#0', attempt: '0' } })).resolves.toEqual({ workspaceId: 'ws-1' });
  for (const query of [{ nodePath: 'a/b#0' }, { runId: 'unknown', nodePath: 'a/b#0' }, { runId, nodePath: 'a/c#0', attempt: '0' }, { runId, nodePath: 'a/b#0', attempt: '1' }, { runId, nodePath: 'a/b#0', attempt: '0', turn: '1' }])
    await expect(waitingWorkflowRun({ params, query })).rejects.toMatchObject({ status: 410 });
});

it.each([
  ['a missing run id', undefined, {}],
  ['an unknown run id', 'unknown', {}],
  ['another execution', 'own', { executionId: 'exec-2' }],
  ['another node', 'own', { nodePath: 'a/c#0' }],
])('ignores %s', async (_name, id, target) => {
  const own = await workflowAgentRuns.registerIn('ws-1', 'exec-1', 'a/b#0', '0', '');
  await expect(send(id === 'own' ? own : id, target)).resolves.toMatchObject({ ignored: 'not a waiting run' });
  expect(mockResume).not.toHaveBeenCalled();
});

it.each([
  ['ignored', () => mockResume.mockResolvedValueOnce({ kind: 'ignored', reason: 'gate not open' })],
  ['failed', () => mockResume.mockRejectedValueOnce(new Error('db down'))],
])('leaves the run waiting when the resume is %s', async (_name, arrange) => {
  const runId = await workflowAgentRuns.registerIn('ws-1', 'exec-1', 'a/b#0', '0', '');
  arrange();
  await send(runId).catch((err: unknown) => expect(err).toMatchObject({ status: 500 }));
  await expect(send(runId)).resolves.toEqual({ success: true });
});

it('takes one delivery of a result at a time', async () => {
  const runId = await workflowAgentRuns.registerIn('ws-1', 'exec-1', 'a/b#0', '0', '');
  let resume = (_outcome: unknown): void => undefined;
  mockResume.mockImplementationOnce(() => new Promise(resolve => void (resume = resolve)));
  const first = send(runId);
  await new Promise(resolve => setImmediate(resolve));
  await expect(send(runId)).rejects.toMatchObject({ status: 503 });
  resume({ kind: 'resumed' });
  await expect(first).resolves.toEqual({ success: true });
  expect(mockResume).toHaveBeenCalledTimes(1);
});

it('keeps the run id out of logged URLs', () => {
  const url = '/api/internal/workflows-v2/claw-callback/exec-1';
  expect(redactSensitiveUrl(`${url}?runId=abc&nodePath=x`)).toBe(`${url}?runId=[REDACTED]&nodePath=x`);
});
