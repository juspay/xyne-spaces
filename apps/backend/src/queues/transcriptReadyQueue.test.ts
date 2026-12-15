const findByExternalId = jest.fn();
const findHeadMessageByCallId = jest.fn();
const processCallWithSummary = jest.fn();
const processTranscript = jest.fn();
const inWorkspace = jest.fn((_tables: unknown, _reason: unknown, _scope: unknown, fn: () => unknown) => fn());
const getJob = jest.fn();
const add = jest.fn();

jest.mock('bull', () => jest.fn().mockImplementation(() => ({ getJob, add, on: jest.fn(), process: jest.fn() })));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/services/redisService', () => ({ redisService: { getRedisConfig: jest.fn() } }));
jest.mock('@/database/repositories', () => ({ repositories: { calls: { findByExternalId }, messages: { findHeadMessageByCallId } } }));
jest.mock('@/bypassAcl/base', () => ({ inWorkspace }));
jest.mock('@/services/transcriptService', () => ({ transcriptService: { processCallWithSummary } }));
jest.mock('@/services/noteTakerTranscriptService', () => ({ noteTakerTranscriptService: { processTranscript } }));
jest.mock('@xyne/shared', () => ({ CallType: { HEADLESS: 'HEADLESS' } }));

import { processTranscriptReady, transcriptReadyJobId, transcriptReadyQueue } from './transcriptReadyQueue';

const liveCall = { externalId: 'room-1', callType: 'AUDIO', createdByUserId: 'u-1', workspaceId: 'ws-1' };

beforeEach(() => {
  jest.clearAllMocks();
  findHeadMessageByCallId.mockResolvedValue({ messageId: 'm-1' });
});

describe('transcript-ready job', () => {
  it("runs a live call's summary in the call's workspace", async () => {
    findByExternalId.mockResolvedValue(liveCall);
    await processTranscriptReady({ callId: 'room-1', hasTranscript: true });
    expect(inWorkspace).toHaveBeenCalledWith(
      [],
      expect.any(String),
      { userId: 'u-1', workspaceId: 'ws-1' },
      expect.any(Function),
    );
    expect(processCallWithSummary).toHaveBeenCalledWith('room-1', 'm-1', true, { rethrowSealedSummaryFailure: true });
    expect(processTranscript).not.toHaveBeenCalled();
  });

  it('routes a note-taker recording to its own pipeline', async () => {
    const call = { ...liveCall, callType: 'HEADLESS' };
    findByExternalId.mockResolvedValue(call);
    await processTranscriptReady({ callId: 'room-1', hasTranscript: false });
    expect(processTranscript).toHaveBeenCalledWith(call, false, undefined);
    expect(processCallWithSummary).not.toHaveBeenCalled();
  });

  it('throws what the pipeline throws, so Bull retries it', async () => {
    findByExternalId.mockResolvedValue(liveCall);
    processCallWithSummary.mockRejectedValue(new Error('db down'));
    await expect(processTranscriptReady({ callId: 'room-1', hasTranscript: true })).rejects.toThrow('db down');
  });

  it("hands the Meet chat's report to the note-taker pipeline", async () => {
    const call = { ...liveCall, callType: 'HEADLESS' };
    findByExternalId.mockResolvedValue(call);
    const meetChat = { messageCount: 2, sealed: true };
    await processTranscriptReady({ callId: 'room-1', hasTranscript: true, meetChat });
    expect(processTranscript).toHaveBeenCalledWith(call, true, meetChat);
  });

  it('keeps a version with more chat apart from one without', () => {
    expect(transcriptReadyJobId('room-1', 3)).not.toEqual(transcriptReadyJobId('room-1', 3, 2));
    expect(transcriptReadyJobId('room-1', 3, 2)).not.toEqual(transcriptReadyJobId('room-1', 3, 4));
    expect(transcriptReadyJobId('room-1', 3, 0)).toEqual(transcriptReadyJobId('room-1', 3));
  });

  it('skips a call that no longer exists', async () => {
    findByExternalId.mockResolvedValue(null);
    await processTranscriptReady({ callId: 'room-1', hasTranscript: true });
    expect(processCallWithSummary).not.toHaveBeenCalled();
  });
});

describe('transcript-ready enqueue', () => {
  const data = { callId: 'room-1', hasTranscript: true };

  it('queues a sealed version under its job id', async () => {
    getJob.mockResolvedValue(null);
    expect(await transcriptReadyQueue.enqueue(data, 3)).toBe(true);
    expect(add).toHaveBeenCalledWith('process', data, { jobId: transcriptReadyJobId('room-1', 3) });
  });

  it('drops a duplicate of a version still queued, running or done', async () => {
    getJob.mockResolvedValue({ isFailed: async () => false, retry: jest.fn() });
    expect(await transcriptReadyQueue.enqueue(data, 3)).toBe(false);
    expect(add).not.toHaveBeenCalled();
  });

  it('retries a version whose job used up its attempts', async () => {
    const retry = jest.fn();
    getJob.mockResolvedValue({ isFailed: async () => true, retry });
    expect(await transcriptReadyQueue.enqueue(data, 3)).toBe(true);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(add).not.toHaveBeenCalled();
  });

  it('queues every plaintext webhook (no count to dedup on)', async () => {
    expect(await transcriptReadyQueue.enqueue(data)).toBe(true);
    expect(getJob).not.toHaveBeenCalled();
    expect(add).toHaveBeenCalledWith('process', data);
  });
});
