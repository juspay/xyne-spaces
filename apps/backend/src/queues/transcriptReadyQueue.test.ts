const findByExternalId = jest.fn();
const findHeadMessageByCallId = jest.fn();
const storedTranscriptReport = jest.fn();
const processCallWithSummary = jest.fn();
const processTranscript = jest.fn();
const runWithContext = jest.fn((_ctx: unknown, fn: () => unknown) => fn());

jest.mock('bull', () => jest.fn());
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/services/redisService', () => ({ redisService: { getRedisConfig: jest.fn() } }));
jest.mock('@/database/repositories', () => ({ repositories: { calls: { findByExternalId }, messages: { findHeadMessageByCallId } } }));
jest.mock('@/database/tenant/context', () => ({ runWithContext }));
jest.mock('@/services/transcriptService', () => ({ transcriptService: { storedTranscriptReport, processCallWithSummary } }));
jest.mock('@/services/noteTakerTranscriptService', () => ({ noteTakerTranscriptService: { processTranscript } }));
jest.mock('@xyne/shared', () => ({ CallType: { HEADLESS: 'HEADLESS' } }));

import { processTranscriptReady, transcriptReadyJobId } from './transcriptReadyQueue';

const report = { transcript: { path: 'transcriptions/room-1.txt', size: 10, entryCount: 3, encrypted: false, durationSeconds: 5, participantCount: 1 } };

beforeEach(() => {
  jest.clearAllMocks();
  storedTranscriptReport.mockResolvedValue(report);
  findHeadMessageByCallId.mockResolvedValue({ messageId: 'm-1' });
});

describe('transcript-ready job', () => {
  it('one job per stored version: a rejoin with more entries gets a new one', () => {
    expect(transcriptReadyJobId('room-1', 3)).toBe(transcriptReadyJobId('room-1', 3));
    expect(transcriptReadyJobId('room-1', 4)).not.toBe(transcriptReadyJobId('room-1', 3));
  });

  it("runs a live call's summary in the call's workspace, from what is stored now", async () => {
    findByExternalId.mockResolvedValue({ externalId: 'room-1', callType: 'AUDIO', createdByUserId: 'u-1', workspaceId: 'ws-1' });
    await processTranscriptReady({ callId: 'room-1' });
    expect(runWithContext).toHaveBeenCalledWith({ userId: 'u-1', workspaceId: 'ws-1' }, expect.any(Function));
    expect(processCallWithSummary).toHaveBeenCalledWith('room-1', 'm-1', report);
    expect(processTranscript).not.toHaveBeenCalled();
  });

  it('routes a note-taker recording to its own pipeline', async () => {
    const call = { externalId: 'room-1', callType: 'HEADLESS', createdByUserId: 'u-1', workspaceId: 'ws-1' };
    findByExternalId.mockResolvedValue(call);
    await processTranscriptReady({ callId: 'room-1' });
    expect(processTranscript).toHaveBeenCalledWith(call, report);
    expect(processCallWithSummary).not.toHaveBeenCalled();
  });

  it('throws what the pipeline throws, so Bull retries it', async () => {
    findByExternalId.mockResolvedValue({ externalId: 'room-1', callType: 'AUDIO', createdByUserId: 'u-1', workspaceId: 'ws-1' });
    processCallWithSummary.mockRejectedValue(new Error('db down'));
    await expect(processTranscriptReady({ callId: 'room-1' })).rejects.toThrow('db down');
  });

  it('skips a call that no longer exists', async () => {
    findByExternalId.mockResolvedValue(null);
    await processTranscriptReady({ callId: 'room-1' });
    expect(storedTranscriptReport).not.toHaveBeenCalled();
  });
});
