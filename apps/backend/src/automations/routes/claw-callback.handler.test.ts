import { randomBytes } from 'node:crypto';
import { handleClawCallback, waitingAutomationRun } from './claw-callback.handler';
import { registerAgentRun } from '../services/agent-run-store';
import { redactSensitiveUrl } from '@/utils/redact';

const mockStore = new Map<string, string>();
const mockUpdate = jest.fn();
/** The step's row. */
const mockRow = { data: {} as Record<string, unknown>, status: 'EXTERNAL_WAIT' };
const mockRedisDown = jest.fn();
const mockEnqueue = jest.fn();

jest.mock('@/services/redisService', () => ({
  redisService: {
    set: async (key: string, value: string) => void mockStore.set(key, value),
    get: async (key: string) => {
      mockRedisDown();
      return mockStore.get(key) ?? null;
    },
    // Stands in for the store's compare-and-delete script.
    getClient: () => ({
      eval: async (_script: string, _keys: number, key: string, value: string) => (mockStore.get(key) === value && mockStore.delete(key) ? 1 : 0),
    }),
  },
}));
jest.mock('@/database/client', () => ({
  db: {
    workflowStep: { findUnique: async () => ({ data: JSON.stringify(mockRow.data), updatedAt: new Date(7), status: mockRow.status, workflowExecution: { status: mockRow.status } }), updateMany: (args: unknown) => mockUpdate(args) },
    workflowExecution: { findUniqueOrThrow: async () => ({ workspaceId: 'ws-1' }) },
  },
}));
jest.mock('../queue/automation.queue', () => ({ automationQueue: { enqueueRun: (...args: unknown[]) => mockEnqueue(...args) } }));
jest.mock('@/framework/api', () => ({
  ContractError: class ContractError extends Error {
    constructor(readonly status: number, readonly body: unknown) {
      super('contract error');
    }
  },
}));
jest.mock('@/workflowsV2/encryption/workflowTransit', () => ({ workflowTransitRequired: () => true }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const step = { executionId: 'exec-1', stepName: 'step_0', workspaceId: 'ws-1' };
const text = `ENC:v1|dek-1|${randomBytes(48).toString('base64')}`;
const result = { status: 'completed', resultJson: { ok: true, note: text } };
const saved = { status: 'completed', result: { ok: true, note: text } };

/** Dispatches a run the step waits for, and reads its id back from the callback path, as the route does. */
async function dispatch(): Promise<string> {
  const url = new URL(await registerAgentRun(step.workspaceId, step.executionId, step.stepName), 'http://spaces');
  expect(url.pathname).toBe('/api/internal/automations/claw-callback/exec-1/step_0');
  const runId = url.searchParams.get('runId') ?? '';
  mockRow.data = { agentRetryCount: 1, waitsFor: runId };
  return runId;
}

beforeEach(() => {
  mockStore.clear();
  Object.assign(mockRow, { data: {}, status: 'EXTERNAL_WAIT' });
  mockUpdate.mockReset().mockImplementation(async ({ data }: { data: { data: string } }) => {
    mockRow.data = JSON.parse(data.data) as Record<string, unknown>;
    return { count: 1 };
  });
  mockRedisDown.mockReset();
  mockEnqueue.mockReset();
});

it('stores the result of a dispatched run and resumes the automation', async () => {
  const runId = await dispatch();
  await expect(handleClawCallback({ ...step, runId }, result)).resolves.toEqual({ success: true });
  const { data, where } = mockUpdate.mock.calls[0][0] as { data: { data: string }; where: unknown };
  // Not on a step that changed since it was read.
  expect(where).toMatchObject({ status: 'EXTERNAL_WAIT', updatedAt: new Date(7) });
  expect(JSON.parse(data.data)).toEqual({ agentRetryCount: 1, waitsFor: runId, agentRawResult: saved });
  expect(mockEnqueue).toHaveBeenCalledWith({ executionId: 'exec-1' }, { jobId: `claw-result-${runId}` });
});

it.each([
  ['the run id is missing', {}],
  ['the run id is unknown', { runId: 'unknown' }],
])('stores nothing when %s', async (_name, other) => {
  await dispatch();
  await expect(handleClawCallback({ ...step, ...other }, result)).resolves.toEqual({ success: true });
  expect(mockUpdate).not.toHaveBeenCalled();
  expect(mockEnqueue).not.toHaveBeenCalled();
});

it.each([
  ['execution', { executionId: 'exec-2' }],
  ['step', { stepName: 'step_1' }],
])('stores nothing on another %s, and leaves the run waiting', async (_name, other) => {
  const runId = await dispatch();
  await handleClawCallback({ ...step, runId, ...other }, result);
  expect(mockUpdate).not.toHaveBeenCalled();
  await handleClawCallback({ ...step, runId }, result);
  expect(mockUpdate).toHaveBeenCalledTimes(1);
});

it('names the workspace of a waiting run, and refuses any other', async () => {
  const runId = await dispatch();
  await expect(waitingAutomationRun({ params: step, query: { runId } })).resolves.toEqual({ workspaceId: 'ws-1' });
  for (const input of [
    { params: step, query: {} },
    { params: step, query: { runId: 'unknown' } },
    { params: { ...step, stepName: 'step_1' }, query: { runId } },
  ]) await expect(waitingAutomationRun(input)).rejects.toMatchObject({ status: 410 });
});

it('stores nothing for an execution of another workspace', async () => {
  const runId = await dispatch();
  await expect(handleClawCallback({ ...step, runId, workspaceId: 'ws-2' }, result)).rejects.toMatchObject({ status: 500 });
  expect(mockUpdate).not.toHaveBeenCalled();
});

it('takes one result per run, while a retry of the step has its own', async () => {
  const first = await dispatch();
  await handleClawCallback({ ...step, runId: first }, result);
  const retry = await dispatch();
  await handleClawCallback({ ...step, runId: first }, result);
  expect(mockUpdate).toHaveBeenCalledTimes(1);
  await handleClawCallback({ ...step, runId: retry }, result);
  expect(mockUpdate).toHaveBeenCalledTimes(2);
});

it('changes nothing on a step that no longer waits', async () => {
  const runId = await dispatch();
  mockRow.status = 'FAILED';
  mockUpdate.mockResolvedValue({ count: 0 });
  await expect(handleClawCallback({ ...step, runId }, result)).resolves.toEqual({ success: true });
  expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({
    where: { workflowExecutionId: 'exec-1', stepName: 'step_0', status: 'EXTERNAL_WAIT', updatedAt: new Date(7), workflowExecution: { status: 'EXTERNAL_WAIT' } },
  }));
  expect(mockEnqueue).not.toHaveBeenCalled();
});

it('takes the result again when the resume could not be queued', async () => {
  const runId = await dispatch();
  mockEnqueue.mockRejectedValueOnce(new Error('queue down'));
  await expect(handleClawCallback({ ...step, runId }, result)).rejects.toMatchObject({ status: 500 });
  await handleClawCallback({ ...step, runId }, result);
  expect(mockEnqueue).toHaveBeenCalledTimes(2);
  await handleClawCallback({ ...step, runId }, result);
  expect(mockEnqueue).toHaveBeenCalledTimes(2);
});

it('answers 500 and takes the result again when it could not be stored', async () => {
  const runId = await dispatch();
  mockUpdate.mockRejectedValueOnce(new Error('db down'));
  await expect(handleClawCallback({ ...step, runId }, result)).rejects.toMatchObject({ status: 500 });
  await handleClawCallback({ ...step, runId }, result);
  expect(mockEnqueue).toHaveBeenCalledTimes(1);
});

it('answers 500 and records nothing when the run cannot be checked', async () => {
  mockRedisDown.mockImplementationOnce(() => { throw new Error('redis down'); });
  await expect(handleClawCallback({ ...step, runId: 'unknown' }, result)).rejects.toMatchObject({ status: 500 });
  expect(mockStore.size).toBe(0);
  expect(mockUpdate).not.toHaveBeenCalled();
});

it('keeps the run id out of logged URLs', async () => {
  const path = await registerAgentRun(step.workspaceId, step.executionId, step.stepName);
  expect(redactSensitiveUrl(path)).toBe('/api/internal/automations/claw-callback/exec-1/step_0?runId=[REDACTED]&workspaceId=ws-1');
});

it('stores nothing of an earlier try on a step that waits for its retry', async () => {
  const first = await dispatch();
  await dispatch();
  await expect(handleClawCallback({ ...step, runId: first }, result)).resolves.toEqual({ success: true });
  expect(mockUpdate).not.toHaveBeenCalled();
  expect(mockEnqueue).not.toHaveBeenCalled();
});

it('asks for the result again when another delivery of it was faster', async () => {
  const runId = await dispatch();
  mockUpdate.mockResolvedValueOnce({ count: 0 });
  await expect(handleClawCallback({ ...step, runId }, result)).rejects.toMatchObject({ status: 500 });
  await expect(handleClawCallback({ ...step, runId }, result)).resolves.toEqual({ success: true });
  expect(mockEnqueue).toHaveBeenCalledTimes(1);
});
