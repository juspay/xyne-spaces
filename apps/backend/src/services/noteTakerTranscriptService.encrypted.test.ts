// A note-taker recording whose transcript the agent sealed (enc-v 3): nothing is read, indexed
// or summarised, and no entry count is recorded, so the dedup lets a later run backfill it.
const findByExternalId = jest.fn();
const updateCall = jest.fn();
const addJob = jest.fn();
const readTranscriptText = jest.fn();

jest.mock('@prisma/client', () => ({ Prisma: {} }));
jest.mock('@/database/repositories', () => ({ repositories: { calls: { findByExternalId, update: updateCall } } }));
jest.mock('@/queues/vespaQueue', () => ({ vespaQueue: { addJob } }));
jest.mock('@/utils/distributedLock', () => ({ acquireLock: jest.fn().mockResolvedValue({}), releaseLock: jest.fn(), keepLockAlive: () => () => {} }));
jest.mock('@/utils/transcriptUnlink', () => ({ isTranscriptUnlinked: () => false }));
jest.mock('@/services/transcriptService', () => ({ transcriptService: { readTranscriptText } }));
jest.mock('@/services/callAi/gatewayLlm', () => ({ isGatewayLlmEnabled: () => false }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('@xyne/shared', () => ({ EntityUserAccess: { VIEW: 'VIEW' } }));
// Everything else the service imports: not reached on this path.
jest.mock('@/database/client', () => ({}));
jest.mock('@/database/repositories/noteTakerCallRepository', () => ({}));
jest.mock('@/vespa/src/types', () => ({}));
jest.mock('@/services/callLlmRetry', () => ({}));
jest.mock('@/services/encryption', () => ({}));
jest.mock('@/services/callDocumentService', () => ({}));
jest.mock('@/services/canvasService', () => ({}));
jest.mock('@/services/detailedSummaryFailureLog', () => ({}));
jest.mock('@/services/canvasAuthService', () => ({}));
jest.mock('@/bots/unified/services/unified-bot-user-service.js', () => ({}));
jest.mock('@/database/repositories/tagRepository', () => ({}));
jest.mock('@/services/callLabelService', () => ({}));
jest.mock('@/services/recordingSharingService', () => ({ recordingSharingService: { execute: jest.fn() } }));
jest.mock('@/utils/callTypeUtils', () => ({}));
jest.mock('@/services/notificationService', () => ({}));
jest.mock('@/services/activity/activityService', () => ({}));
jest.mock('@/services/recordingSummaryMarkedItems', () => ({}));
jest.mock('@/services/callSummaryAppEventService', () => ({}));

import type { Call } from '@prisma/client';
import { noteTakerTranscriptService } from './noteTakerTranscriptService';

const sealed = { transcript: { path: 'transcriptions/room-1.txt', size: 1000, entryCount: 12, encrypted: true, durationSeconds: 60, participantCount: 2 } };
const call = { id: 'c-1', externalId: 'room-1', metadata: { channelId: undefined } } as unknown as Call;

beforeEach(() => {
  jest.clearAllMocks();
  findByExternalId.mockResolvedValue(call);
});

describe('note-taker, agent-sealed transcript', () => {
  it('records the path and the summary as pending, but no entry count, and indexes nothing', async () => {
    await noteTakerTranscriptService.processTranscript(call, sealed);
    expect(updateCall).toHaveBeenCalledWith('c-1', { transcript: 'transcriptions/room-1.txt' });
    expect(updateCall).toHaveBeenCalledWith('c-1', { metadata: { channelId: undefined, summaryPending: 'gateway' } });
    expect(JSON.stringify(updateCall.mock.calls)).not.toContain('transcriptEntryCount');
    expect(readTranscriptText).not.toHaveBeenCalled();
    expect(addJob).not.toHaveBeenCalled();
  });

  it('runs again on a later webhook or reconcile (the dedup never says already processed)', async () => {
    findByExternalId.mockResolvedValue({ ...call, metadata: { summaryPending: 'gateway' } });
    await noteTakerTranscriptService.processTranscript({ ...call, metadata: { summaryPending: 'gateway' } } as unknown as Call, sealed);
    expect(updateCall).toHaveBeenCalledWith('c-1', { transcript: 'transcriptions/room-1.txt' });
  });
});
