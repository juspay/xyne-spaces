import { UnreadableString } from '@xyne/spec';
import { handleAutoDraftCallback, waitingAutoDraftRun } from './autodraftCallback.handler';
import { registerAutoDraftRun } from '@/services/autoDraftRunStore';
import { redisService } from '@/services/redisService';
import { redactSensitiveUrl } from '@/utils/redact';
import { clearAutoDraftGeneratingFromCallback, persistAutoDraftFromCallback } from '@/bypassAcl/emailFetchServices';

const mockStore = new Map<string, string>();

jest.mock('@/services/redisService', () => ({
  redisService: {
    set: jest.fn(async (key: string, value: string) => {
      mockStore.set(key, value);
      return true;
    }),
    get: jest.fn(async (key: string) => mockStore.get(key) ?? null),
    // Stands in for the store's compare-and-delete script.
    getClient: () => ({
      eval: async (_script: string, _keys: number, key: string, value: string) =>
        mockStore.get(key) === value && mockStore.delete(key) ? 1 : 0,
      set: async (key: string, value: string) => (mockStore.has(key) ? null : (mockStore.set(key, value), 'OK')),
      del: async (key: string) => mockStore.delete(key),
    }),
  },
}));
jest.mock('@/workflowsV2/encryption/workflowTransit', () => ({ workflowTransitRequired: () => true }));
jest.mock('@/database/client', () => ({
  db: { channel: { findUnique: jest.fn(async () => ({ workspaceId: 'ws-1' })) } },
}));
jest.mock('@/bypassAcl/emailFetchServices', () => ({
  clearAutoDraftGeneratingFromCallback: jest.fn(async () => undefined),
  persistAutoDraftFromCallback: jest.fn(async () => undefined),
}));
jest.mock('@/framework/api', () => ({
  ContractError: class ContractError extends Error {
    constructor(readonly status: number, readonly body: unknown) {
      super('contract error');
    }
  },
}));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const persist = jest.mocked(persistAutoDraftFromCallback);
const clear = jest.mocked(clearAutoDraftGeneratingFromCallback);

const completed = { sessionId: 's', status: 'completed', result: UnreadableString.make('Hello') };
const failed = { sessionId: 's', status: 'failed', error: UnreadableString.make('capacity') };
const thread = { conversationId: 'conv-1', channelId: 'chan-1' };

/** Dispatches a run and reads its id back from the callback path, as the route does. */
async function dispatch(): Promise<string> {
  const url = new URL(await registerAutoDraftRun('ws-1', 'conv-1', 'chan-1'), 'http://spaces');
  expect(url.pathname).toBe('/api/internal/email/autodraft-callback/conv-1/chan-1');
  return url.searchParams.get('runId') ?? '';
}

beforeEach(() => {
  mockStore.clear();
  jest.clearAllMocks();
});

describe('handleAutoDraftCallback', () => {
  it('stores the result sent to the dispatched callback URL', async () => {
    const runId = await dispatch();
    await expect(handleAutoDraftCallback({ ...thread, runId }, completed)).resolves.toEqual({ success: true, persisted: true });
    expect(persist).toHaveBeenCalledWith('ws-1', expect.objectContaining({ ...thread, summary: completed.result }));
  });

  it.each([
    ['no run was dispatched', false, { ...thread, runId: 'made-up' }],
    ['the run id is missing', true, thread],
    ['the run id is wrong', true, { ...thread, runId: 'made-up' }],
  ])('writes nothing when %s', async (_name, dispatched, params) => {
    if (dispatched) await dispatch();
    for (const body of [completed, failed]) {
      await expect(handleAutoDraftCallback(params, body)).resolves.toEqual({ success: true, persisted: false });
    }
    expect(persist).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });

  it.each([
    ['conversation', { conversationId: 'conv-2', channelId: 'chan-1' }],
    ['channel', { conversationId: 'conv-1', channelId: 'chan-2' }],
  ])('refuses a real run id on another %s, and leaves the run waiting', async (_name, other) => {
    const runId = await dispatch();
    await handleAutoDraftCallback({ ...other, runId }, completed);
    await handleAutoDraftCallback({ ...other, runId }, failed);
    expect(persist).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    await expect(handleAutoDraftCallback({ ...thread, runId }, completed)).resolves.toMatchObject({ persisted: true });
  });

  it('is answered only while its run waits, in the workspace it was dispatched in', async () => {
    const runId = await dispatch();
    await expect(waitingAutoDraftRun({ params: thread, query: { runId } })).resolves.toEqual({ workspaceId: 'ws-1' });
    await expect(waitingAutoDraftRun({ params: { ...thread, channelId: 'chan-2' }, query: { runId } })).rejects.toMatchObject({ status: 410 });
    await expect(waitingAutoDraftRun({ params: thread, query: {} })).rejects.toMatchObject({ status: 410 });
  });

  it('takes a draft again that could not be saved', async () => {
    const runId = await dispatch();
    persist.mockRejectedValueOnce(new Error('db down'));
    await expect(handleAutoDraftCallback({ ...thread, runId }, completed)).rejects.toMatchObject({ status: 500 });
    await expect(handleAutoDraftCallback({ ...thread, runId }, completed)).resolves.toMatchObject({ persisted: true });
  });

  it('asks for a draft again while an earlier delivery of it is being saved', async () => {
    const runId = await dispatch();
    let fail = (_err: Error): void => undefined;
    persist.mockImplementationOnce(() => new Promise((_resolve, reject) => void (fail = reject)));
    const first = handleAutoDraftCallback({ ...thread, runId }, completed);
    await new Promise(resolve => setImmediate(resolve));
    await expect(handleAutoDraftCallback({ ...thread, runId }, completed)).rejects.toMatchObject({ status: 503 });
    fail(new Error('db down'));
    await expect(first).rejects.toMatchObject({ status: 500 });
    await expect(handleAutoDraftCallback({ ...thread, runId }, completed)).resolves.toMatchObject({ persisted: true });
  });

  it('takes a result once', async () => {
    const runId = await dispatch();
    await handleAutoDraftCallback({ ...thread, runId }, completed);
    await expect(handleAutoDraftCallback({ ...thread, runId }, completed)).resolves.toMatchObject({ persisted: false });
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['failed', failed],
    ['blank', { status: 'completed' }],
  ])('clears the generating marker on a %s result, and still takes a later draft', async (_name, body) => {
    const runId = await dispatch();
    await expect(handleAutoDraftCallback({ ...thread, runId }, body)).resolves.toMatchObject({ persisted: false });
    expect(clear).toHaveBeenCalledWith('ws-1', 'conv-1');
    await expect(handleAutoDraftCallback({ ...thread, runId }, completed)).resolves.toMatchObject({ persisted: true });
  });

  it('keeps the draft of a running run when a newer dispatch never runs', async () => {
    const running = await dispatch();
    await dispatch(); // refused by claw: no callback ever comes
    await expect(handleAutoDraftCallback({ ...thread, runId: running }, completed)).resolves.toMatchObject({ persisted: true });
  });

  it('answers 500 and writes nothing when Redis fails', async () => {
    const runId = await dispatch();
    jest.mocked(redisService.get).mockRejectedValueOnce(new Error('redis down'));
    await expect(handleAutoDraftCallback({ ...thread, runId }, failed)).rejects.toMatchObject({ status: 500 });
    expect(clear).not.toHaveBeenCalled();
  });
});

describe('registerAutoDraftRun', () => {
  it('records the run for 24 hours', async () => {
    await dispatch();
    expect(redisService.set).toHaveBeenCalledWith(expect.any(String), expect.any(String), 24 * 60 * 60);
  });

  it('gives no callback path when the run cannot be recorded', async () => {
    jest.mocked(redisService.set).mockRejectedValueOnce(new Error('redis down'));
    await expect(registerAutoDraftRun('ws-1', 'conv-1', 'chan-1')).rejects.toThrow('redis down');
  });

  it('has its run id kept out of logged URLs', async () => {
    const path = await registerAutoDraftRun('ws-1', 'conv-1', 'chan-1');
    const runId = new URL(path, 'http://spaces').searchParams.get('runId') ?? '';
    for (const url of [path, path.replace('?', '?a=1&')]) {
      expect(redactSensitiveUrl(url)).toContain('runId=[REDACTED]');
      expect(redactSensitiveUrl(url)).not.toContain(runId);
    }
  });
});
