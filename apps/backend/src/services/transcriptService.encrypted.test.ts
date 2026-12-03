// The agent-sealed (enc-v 3) transcript path: what is recorded, what the reconcile dedup
// reads, and that nothing tries to read or index the sealed text.
const headObject = jest.fn();
const findByExternalId = jest.fn();
const findChannelById = jest.fn();
const findMessageById = jest.fn();
const updateMessage = jest.fn();
const updateCall = jest.fn();
const findTranscriptByCallId = jest.fn();
const createAttachment = jest.fn();
const updateAttachment = jest.fn();
const findHeadMessageByCallId = jest.fn();
const getPostCallAiSkipReason = jest.fn();
const addJob = jest.fn();

jest.mock('@/database/repositories', () => ({
  repositories: {
    calls: { findByExternalId, update: updateCall, getPostCallAiSkipReason },
    channels: { findById: findChannelById },
    messages: { findById: findMessageById, update: updateMessage, findHeadMessageByCallId },
    messageAttachments: { findTranscriptByCallId, create: createAttachment, update: updateAttachment },
  },
}));
jest.mock('@/services/storage', () => ({ getStorageService: () => ({ headObject, getFileBuffer: jest.fn() }) }));
jest.mock('@/config/env', () => ({ config: { gcs: { transcriptionBucketName: 'transcripts' }, fileStorage: { provider: 'gcs' } } }));
jest.mock('@/queues/vespaQueue', () => ({ vespaQueue: { addJob } }));
jest.mock('@/utils/distributedLock', () => ({ acquireLock: jest.fn().mockResolvedValue({}), releaseLock: jest.fn(), keepLockAlive: () => () => {} }));
jest.mock('@/services/callAi/gatewayLlm', () => ({ isGatewayLlmEnabled: () => false }));
jest.mock('@/utils/transcriptUnlink', () => ({ isTranscriptUnlinked: () => false }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('@xyne/shared', () => ({
  MessageType: {}, AttachmentEntityType: { CHAT: 'CHAT' }, CallOrigin: {}, CallType: {}, TicketPriority: {}, NotificationType: {}, TagMethod: {},
}));
// Everything else the service imports: not reached on these paths.
jest.mock('@/services/canvasService', () => ({}));
jest.mock('@/bots/unified/services/unified-bot-user-service.js', () => ({}));
jest.mock('@/services/notificationService', () => ({}));
jest.mock('@/database/client', () => ({}));
jest.mock('@/services/pulseService', () => ({}));
jest.mock('@/vespa/src/types', () => ({}));
jest.mock('@/services/cacConfigService', () => ({}));
jest.mock('@/services/otel/suggestionMetrics', () => ({}));
jest.mock('./callLlmRetry', () => ({}));
jest.mock('@/services/encryption', () => ({}));
jest.mock('@/services/callRecordingService', () => ({}));
jest.mock('@/services/callLabelService', () => ({}));
jest.mock('@/services/callDocumentService', () => ({}));
jest.mock('@/services/callNotesCanvasService', () => ({}));
jest.mock('@/utils/callTypeUtils', () => ({}));
jest.mock('@/services/detailedSummaryFailureLog', () => ({}));
jest.mock('@/services/recordingSummaryTemplates', () => ({}));
jest.mock('@/utils/concurrency', () => ({}));
jest.mock('@/bypassAcl/transactions/transcriptService', () => ({}));
jest.mock('@/services/callSummaryAppEventService', () => ({}));

import { transcriptService } from './transcriptService';

const SEALED = { 'enc-v': '3', 'enc-wdek': 'ENC:v1|ws|abc', 'transcript-bytes': '1000', 'transcript-entries': '12', 'transcript-start': '100', 'transcript-end': '160', 'transcript-participants': '2' };
const call = { id: 'c-1', externalId: 'room-1', channelId: 'ch-1', createdByUserId: 'u-1', metadata: {} };

beforeEach(() => {
  jest.clearAllMocks();
  findByExternalId.mockResolvedValue(call);
  findChannelById.mockResolvedValue({ workspaceId: 'ws-1' });
  findMessageById.mockResolvedValue({ conversationId: 'conv-1' });
  findHeadMessageByCallId.mockResolvedValue({ messageId: 'm-1' });
  getPostCallAiSkipReason.mockResolvedValue({ reason: null });
  createAttachment.mockResolvedValue({ id: 'a-1' });
  findTranscriptByCallId.mockResolvedValue(null);
  headObject.mockImplementation((path: string) => (path.endsWith('_identified.txt') ? null : { size: 1032, metadata: SEALED }));
  jest.spyOn(transcriptService as never, 'purgeTranslatedTranscriptCache' as never).mockResolvedValue(undefined as never);
});

describe('an agent-sealed transcript', () => {
  it('reports the text size the agent recorded (not the sealed size) and that it is encrypted', async () => {
    const report = await transcriptService.storedTranscriptReport('room-1');
    expect(report?.transcript).toMatchObject({ size: 1000, entryCount: 12, encrypted: true, durationSeconds: 60 });
    headObject.mockResolvedValue({ size: 500, metadata: { 'transcript-entries': '3' } });
    expect((await transcriptService.storedTranscriptReport('room-1'))?.transcript).toMatchObject({ size: 500, encrypted: false });
    headObject.mockResolvedValue({ size: 1032, metadata: { 'enc-v': '3', 'transcript-entries': '3' } });
    expect((await transcriptService.storedTranscriptReport('room-1'))?.transcript).toMatchObject({ size: 0, encrypted: true });
  });

  it("records the attachment with its size and the summary as pending the gateway", async () => {
    const report = (await transcriptService.storedTranscriptReport('room-1'))!;
    await transcriptService.recordTranscript('room-1', 'm-1', report);
    expect(createAttachment).toHaveBeenCalledWith(expect.objectContaining({
      size: 1000,
      metadata: expect.objectContaining({ encrypted: true, summaryPending: 'gateway', entryCount: 12 }),
    }));
  });

  it('is still reprocessed by the reconcile while its summary is pending, so it can be backfilled', async () => {
    const process = jest.spyOn(transcriptService, 'processCallWithSummary').mockResolvedValue();
    findTranscriptByCallId.mockResolvedValue({ metadata: { entryCount: 12, summaryPending: 'gateway' } });
    await transcriptService.reconcileTranscriptFromGcs('room-1');
    expect(process).toHaveBeenCalledTimes(1);

    findTranscriptByCallId.mockResolvedValue({ metadata: { entryCount: 12 } });
    await transcriptService.reconcileTranscriptFromGcs('room-1');
    expect(process).toHaveBeenCalledTimes(1);
    process.mockRestore();
  });

  it('is neither read nor indexed by the summary run', async () => {
    jest.spyOn(transcriptService as never, 'postNotesCanvasReplyIfPresent' as never).mockResolvedValue(undefined as never);
    const read = jest.spyOn(transcriptService, 'readTranscriptText');
    const report = (await transcriptService.storedTranscriptReport('room-1'))!;
    await transcriptService.processCallWithSummary('room-1', 'm-1', report);
    expect(createAttachment).toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(addJob).not.toHaveBeenCalled();
  });
});
