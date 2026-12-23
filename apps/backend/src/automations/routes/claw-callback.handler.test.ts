import { handleClawCallback } from './claw-callback.handler';
import { registerAgentRun } from '../services/agent-run-store';
import { redactSensitiveUrl } from '@/utils/redact';

const mockStore = new Map<string, string>();
const mockUpsert = jest.fn();
const mockRedisDown = jest.fn();
const mockEnqueue = jest.fn();

jest.mock('@/services/redisService', () => ({
  redisService: {
    set: async (key: string, value: string) => void mockStore.set(key, value),
    // Stands in for the store's compare-and-delete script.
    getClient: () => ({
      eval: async (_script: string, _keys: number, key: string, value: string) => {
        mockRedisDown();
        return mockStore.get(key) === value && mockStore.delete(key) ? 1 : 0;
      },
    }),
  },
}));
jest.mock('@/database/client', () => ({
  db: {
    workflowStep: { findUnique: async () => ({ data: '{"agentRetryCount":1}' }), upsert: (args: unknown) => mockUpsert(args) },
    workflowExecution: { findUniqueOrThrow: async () => ({ workspaceId: 'ws-1' }) },
  },
}));
jest.mock('../queue/automation.queue', () => ({ automationQueue: { enqueueRun: (args: unknown) => mockEnqueue(args) } }));
jest.mock('@/framework/api', () => ({
  ContractError: class ContractError extends Error {
    constructor(readonly status: number, readonly body: unknown) {
      super('contract error');
    }
  },
}));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const step = { executionId: 'exec-1', stepName: 'step_0' };
const result = { status: 'completed', result: '{"ok":true}' };

/** Dispatches a run and reads its id back from the callback path, as the route does. */
async function dispatch(): Promise<string> {
  const url = new URL(await registerAgentRun(step.executionId, step.stepName), 'http://spaces');
  expect(url.pathname).toBe('/api/internal/automations/claw-callback/exec-1/step_0');
  return url.searchParams.get('runId') ?? '';
}

beforeEach(() => {
  mockStore.clear();
  mockUpsert.mockReset();
  mockRedisDown.mockReset();
  mockEnqueue.mockReset();
});

it('stores the result of a dispatched run and resumes the automation', async () => {
  const runId = await dispatch();
  await expect(handleClawCallback({ ...step, runId }, result)).resolves.toEqual({ success: true });
  const { update } = mockUpsert.mock.calls[0][0] as { update: { data: string } };
  expect(JSON.parse(update.data)).toEqual({ agentRetryCount: 1, agentRawResult: result });
  expect(mockEnqueue).toHaveBeenCalledWith({ executionId: 'exec-1' });
});

it.each([
  ['the run id is missing', {}],
  ['the run id is unknown', { runId: 'unknown' }],
])('stores nothing when %s', async (_name, other) => {
  await dispatch();
  await expect(handleClawCallback({ ...step, ...other }, result)).resolves.toEqual({ success: true });
  expect(mockUpsert).not.toHaveBeenCalled();
  expect(mockEnqueue).not.toHaveBeenCalled();
});

it.each([
  ['execution', { executionId: 'exec-2' }],
  ['step', { stepName: 'step_1' }],
])('stores nothing on another %s, and leaves the run waiting', async (_name, other) => {
  const runId = await dispatch();
  await handleClawCallback({ ...step, runId, ...other }, result);
  expect(mockUpsert).not.toHaveBeenCalled();
  await handleClawCallback({ ...step, runId }, result);
  expect(mockUpsert).toHaveBeenCalledTimes(1);
});

it('takes one result per run, while a retry of the step has its own', async () => {
  const first = await dispatch();
  await handleClawCallback({ ...step, runId: first }, result);
  const retry = await dispatch();
  await handleClawCallback({ ...step, runId: first }, result);
  expect(mockUpsert).toHaveBeenCalledTimes(1);
  await handleClawCallback({ ...step, runId: retry }, result);
  expect(mockUpsert).toHaveBeenCalledTimes(2);
});

it('answers 500 and takes the result again when it could not be stored', async () => {
  const runId = await dispatch();
  mockUpsert.mockRejectedValueOnce(new Error('db down'));
  await expect(handleClawCallback({ ...step, runId }, result)).rejects.toMatchObject({ status: 500 });
  await handleClawCallback({ ...step, runId }, result);
  expect(mockEnqueue).toHaveBeenCalledTimes(1);
});

it('answers 500 and records nothing when the run cannot be checked', async () => {
  mockRedisDown.mockImplementationOnce(() => { throw new Error('redis down'); });
  await expect(handleClawCallback({ ...step, runId: 'unknown' }, result)).rejects.toMatchObject({ status: 500 });
  expect(mockStore.size).toBe(0);
  expect(mockUpsert).not.toHaveBeenCalled();
});

it('keeps the run id out of logged URLs', async () => {
  const path = await registerAgentRun(step.executionId, step.stepName);
  expect(redactSensitiveUrl(path)).toBe('/api/internal/automations/claw-callback/exec-1/step_0?runId=[REDACTED]');
});
