import type { ExternalSource } from '@prisma/client';

const gmail = { listMessageRefsFromHistory: jest.fn(), getMessageById: jest.fn(), parseEmailData: jest.fn() };
const findByExternalIds = jest.fn();
const sync = jest.fn();
const advanceSyncCursor = jest.fn();
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

jest.mock('@/services/googleService', () => ({ GoogleService: { fromEncryptedCredentials: () => gmail } }));
jest.mock('@/utils/logger', () => ({ logger }));
jest.mock('@/config/env', () => ({ config: { emailFetch: { batchSize: 5, batchDelayMs: 0 } } }));
jest.mock('@/services/emailService', () => ({ emailService: {} }));
jest.mock('@/services/externalAttachmentService', () => ({ AttachmentConversionService: {} }));
jest.mock('@/services/dlResolver', () => ({ parseDlAliases: () => [] }));
jest.mock('@/database/repositories/emailChannelPreferenceRepository', () => ({ EmailChannelPreferenceRepository: class {} }));
jest.mock('@/database/repositories/channelRepository', () => ({ ChannelRepository: class {} }));
jest.mock('@/database/repositories/emailRepository', () => ({ EmailRepository: class {} }));
jest.mock('@/database/repositories/externalMessageRepository', () => ({
  ExternalMessageRepository: class {
    findByExternalIds = findByExternalIds;
  },
}));
jest.mock('@/services/syncCursorRecovery', () => ({ advanceSyncCursor }));
jest.mock('@xyne/shared', () => ({ MessageDirection: { INCOMING: 'INCOMING', OUTGOING: 'OUTGOING' } }));
jest.mock('../../core/core', () => ({ externalSourceCore: { sync } }));
jest.mock('./attachments', () => ({ preDownloadGmailAttachments: async () => [] }));
jest.mock('./transformer', () => ({
  GoogleTransformer: class {
    transform = async (payload: { parsedEmail: { messageId: string } }) => ({
      success: true,
      data: { externalId: payload.parsedEmail.messageId },
    });
  },
}));

import { catchUpFromCursor } from './refetch';
import { POLL_CATCH_UP_OPTIONS } from './mailboxPoll';

const source = (channelId: string | null = 'ch-1') =>
  ({ id: 'src-1', name: 'google-desk', channelId, credentials: 'x', lastSyncCursor: '100' }) as ExternalSource;

const run = (options = {}, channelId: string | null = 'ch-1') =>
  catchUpFromCursor(source(channelId), {} as never, '100', options);

const ref = (id: string, threadId = id) => ({ id, threadId });
const ingested = () => sync.mock.calls.map(call => call[2].externalId);

describe('catchUpFromCursor', () => {
  let labels: Record<string, { labelIds: string[]; ageMs: number }>;

  beforeEach(() => {
    jest.clearAllMocks();
    labels = {};
    findByExternalIds.mockResolvedValue([]);
    sync.mockResolvedValue([{ action: 'created', isNew: true }]);
    gmail.getMessageById.mockImplementation(async (id: string) => {
      const { labelIds, ageMs } = labels[id] ?? { labelIds: ['INBOX'], ageMs: 0 };
      return { id, labelIds, internalDate: String(Date.now() - ageMs) };
    });
    gmail.parseEmailData.mockImplementation((message: { id: string }) => ({ messageId: message.id }));
  });

  const history = (...messages: ReturnType<typeof ref>[]) =>
    gmail.listMessageRefsFromHistory.mockResolvedValue({ messages, historyId: '200' });

  it('ingests new mail and advances the cursor', async () => {
    history(ref('a'), ref('b'));
    expect(await run(POLL_CATCH_UP_OPTIONS)).toMatchObject({ processed: 2, deferred: 0 });
    expect(advanceSyncCursor).toHaveBeenCalledWith('src-1', '200');
  });

  it('holds a reply just sent and the cursor, but not other threads', async () => {
    history(ref('reply', 't1'), ref('answer', 't1'), ref('other', 't2'));
    labels.reply = { labelIds: ['SENT'], ageMs: 1_000 };
    expect(await run(POLL_CATCH_UP_OPTIONS)).toMatchObject({ processed: 1, deferred: 2, errors: [] });
    expect(ingested()).toEqual(['other']);
    expect(advanceSyncCursor).not.toHaveBeenCalled();
  });

  it('ingests a sent message once it has settled', async () => {
    history(ref('reply'));
    labels.reply = { labelIds: ['SENT'], ageMs: 61_000 };
    expect(await run(POLL_CATCH_UP_OPTIONS)).toMatchObject({ processed: 1, deferred: 0 });
    expect(advanceSyncCursor).toHaveBeenCalled();
  });

  it('does not fetch a reply the desk already stored', async () => {
    history(ref('reply'));
    findByExternalIds.mockResolvedValue([{ externalId: 'reply', direction: 'OUTGOING' }]);
    await run(POLL_CATCH_UP_OPTIONS);
    expect(gmail.getMessageById).not.toHaveBeenCalled();
    expect(advanceSyncCursor).toHaveBeenCalled();
  });

  it('still offers a stored reply to the other desks of a workspace mailbox', async () => {
    history(ref('reply'));
    labels.reply = { labelIds: ['SENT'], ageMs: 61_000 };
    findByExternalIds.mockResolvedValue([{ externalId: 'reply', direction: 'OUTGOING' }]);
    await run(POLL_CATCH_UP_OPTIONS, null);
    expect(ingested()).toEqual(['reply']);
  });

  it('holds the cursor when a message fails', async () => {
    history(ref('a'));
    sync.mockRejectedValue(new Error('boom'));
    expect((await run(POLL_CATCH_UP_OPTIONS)).errors).toEqual(['boom']);
    expect(advanceSyncCursor).not.toHaveBeenCalled();
  });

  it('stops and holds the cursor when the lock is lost', async () => {
    history(ref('a', 't'), ref('b', 't'));
    let calls = 0;
    const result = await run({ ...POLL_CATCH_UP_OPTIONS, shouldContinue: () => calls++ === 0 });
    expect(result).toMatchObject({ processed: 1, deferred: 1 });
    expect(advanceSyncCursor).not.toHaveBeenCalled();
  });

  it('is quiet when there is nothing new', async () => {
    history();
    await run(POLL_CATCH_UP_OPTIONS);
    expect(advanceSyncCursor).toHaveBeenCalledWith('src-1', '200');
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('is unchanged without options (push and pull)', async () => {
    history(ref('reply'));
    labels.reply = { labelIds: ['SENT'], ageMs: 0 };
    findByExternalIds.mockResolvedValue([{ externalId: 'reply', direction: 'OUTGOING' }]);
    expect(await run()).toMatchObject({ processed: 1, deferred: 0 });
    expect(advanceSyncCursor).toHaveBeenCalled();
  });
});
