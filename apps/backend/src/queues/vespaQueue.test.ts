const add = jest.fn();
const getJob = jest.fn();
const currentWorkspaceId = jest.fn();

jest.mock('bull', () => jest.fn().mockImplementation((name: string) => ({ name, add, getJob, on: jest.fn(), close: jest.fn() })));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/database/client', () => ({ db: {} }));
jest.mock('@/services/otel/vespaMetrics', () => ({ registerVespaBackfillQueueMetrics: jest.fn() }));
jest.mock('@/database/tenant/context', () => ({ currentWorkspaceId }));
jest.mock('@/config/env', () => ({
  config: {
    redis: { host: 'localhost', port: 6379 },
    vespa: {
      queueNames: 'vespa-ingestion,vespa-files',
      fileQueueName: 'vespa-files',
      backfillQueueNames: 'vespa-backfill-normal',
      backfillFileQueueName: 'vespa-backfill-file',
    },
    fileNameOnlyFeed: { queuePriority: 1 },
    kbIngestion: { queuePriority: 2 },
  },
}));

import { vespaQueue as queue } from './vespaQueue';

const queued = () => add.mock.calls[0][1];

beforeAll(async () => {
  await queue.initialize();
});

beforeEach(() => {
  jest.clearAllMocks();
  add.mockResolvedValue({ id: 'job-1' });
  getJob.mockResolvedValue(null);
  currentWorkspaceId.mockReturnValue(null);
});

describe('VespaQueue.addJob workspace', () => {
  it('carries the workspace the caller is running in when the job names none', async () => {
    currentWorkspaceId.mockReturnValue('ws-1');
    await queue.addJob({ schema: 'ticket', jobType: 'feed', docId: 'ticket-1' });
    expect(queued()).toEqual({ schema: 'ticket', jobType: 'feed', docId: 'ticket-1', workspaceId: 'ws-1' });
  });

  it('keeps the workspace the job names', async () => {
    currentWorkspaceId.mockReturnValue('ws-1');
    await queue.addJob({ schema: 'ticket', jobType: 'feed', docId: 'ticket-1', workspaceId: 'ws-2' });
    expect(queued().workspaceId).toBe('ws-2');
  });

  it('adds none when there is no workspace to take', async () => {
    await queue.addJob({ schema: 'ticket', jobType: 'delete', docId: 'ticket-1' });
    expect('workspaceId' in queued()).toBe(false);
  });
});
