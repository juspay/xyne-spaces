/**
 * Slack conversation ingest for messages collected through the migration gateway's format: the
 * per-message path of ingestConversationSlack, step for step, except that the backend never reads
 * what people wrote. Each message's content is built by the encryption service from its collected
 * record (ingest parser `slackImportedMessage`) and stored as it comes back; the users it
 * mentions and its files come from the record's facts; its files were stored at collection.
 */

import { ExternalEntityType, MessageDirection, MessageType, WorkspaceRole } from '@xyne/shared';
import { type SlackMentionTargets } from '@xyne/transform';
import { logger } from '@/utils/logger';
import { UserRepository } from '@/database/repositories/users';
import { MessageRepository } from '@/database/repositories/messageRepository';
import { ExternalMessageRepository } from '@/database/repositories/externalMessageRepository';
import { ExternalSourceRepository } from '@/database/repositories/externalSourceRepository';
import { ChannelRepository } from '@/database/repositories/channelRepository';
import { ChannelParticipantRepository } from '@/database/repositories/channelParticipantRepository';
import { encrypt } from '@/services/encryptionService';
import { conversationService } from '@/services/conversationService';
import type { UploadedFileResult } from '@/services/fileUploadService';
import { ingestHeld } from '@/services/encryption/sealedBuilder';
import type { UserInfoCache } from '../slack/utils/extractConversation';
import { findOrCreateApp, findOrCreateUser, parseSlackTimestamp } from './ingestConversationSlack';

/** A file collection stored: where, and its name as `message_attachments.originalFilename` stores it. */
export interface ImportedSlackFile {
  name: string;
  mimeType: string;
  storedPath: string;
  storedFilename: string;
  size: number;
}

/**
 * What a message's content is built from: its body as collected (ciphertext through the gateway),
 * whether it is a bot's, its mentions resolved, its huddle's names, its custom emojis, and its
 * files' names (shown when it has no content and none of its files was imported).
 */
export interface ImportedSlackContent {
  body: string;
  isBotContext: boolean;
  mentions: SlackMentionTargets;
  mentionedUserIds: string[];
  huddleNames: string[];
  fileNames: string[];
  emojis: Array<{ id: string; name: string }>;
}

interface ImportedSlackAuthor {
  userEmail?: string;
  userName?: string;
  userId?: string;
  isDeactivated?: boolean;
  botId?: string;
  botUserId?: string;
  botName?: string;
}

export interface ImportedSlackReply extends ImportedSlackAuthor {
  externalThreadId: string;
  content: ImportedSlackContent;
  files: ImportedSlackFile[];
  isPinned?: boolean;
  showInChannel?: boolean;
}

export interface ImportedSlackMessage extends ImportedSlackAuthor {
  externalId: string;
  content: ImportedSlackContent;
  files: ImportedSlackFile[];
  isPinned?: boolean;
  replies?: ImportedSlackReply[];
}

export interface IngestImportedSlackConversationInput {
  messages: ImportedSlackMessage[];
  externalSourceName: string;
  channelId: string;
  workspaceId: string;
  /** Pause (ms) between messages to cap DB/Vespa-queue rate; 0/undefined = unpaced. */
  interMessageDelayMs?: number;
  onProgress?: () => void;
}

export interface IngestImportedSlackConversationResult {
  success: boolean;
  errorDetails?: string[];
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : 'Unknown error');

/** Ingests `messages` (and their threads) into `channelId`. Idempotent: messages already imported are skipped. */
export async function ingestImportedSlackConversation(
  input: IngestImportedSlackConversationInput,
): Promise<IngestImportedSlackConversationResult> {
  const { messages, externalSourceName, channelId, workspaceId, interMessageDelayMs = 0, onProgress } = input;
  logger.info('[IngestSlack] Starting ingestion (gateway format)', { externalSourceName, channelId, messageCount: messages.length });

  const errorDetails: string[] = [];
  try {
    const externalSourceRepo = new ExternalSourceRepository();
    const externalMessageRepo = new ExternalMessageRepository();
    const userRepo = new UserRepository();
    const messageRepo = new MessageRepository();
    const channelRepo = new ChannelRepository();
    const participantRepo = new ChannelParticipantRepository();

    let externalSource = await externalSourceRepo.findByName(externalSourceName);
    if (!externalSource) {
      externalSource = await externalSourceRepo.create({
        name: externalSourceName,
        sourceType: 'slack',
        displayName: 'Slack Migration',
        channelId,
        credentials: encrypt(JSON.stringify({ botToken: 'slack-migration-offline' })),
      });
      logger.info('[IngestSlack] External source created', { externalSourceId: externalSource.id });
    }
    const externalSourceId = externalSource.id;

    const userCache = new Map<string, { id: string; isDeactivated: boolean }>();
    const botCache: UserInfoCache = new Map();
    let channelParticipantIds: Set<string> | null = null;

    const resolveSender = async (author: ImportedSlackAuthor): Promise<string> => {
      if (author.userId) return author.userId;
      if (author.botId) return findOrCreateApp(author.botName ?? author.botId, author.botId, botCache, author.botUserId, workspaceId);
      if (!author.userEmail || !author.userName) {
        throw new Error(`Missing user information: userId=${author.userId}, email=${author.userEmail}, name=${author.userName}`);
      }
      return findOrCreateUser(author.userEmail, author.userName, author.isDeactivated ?? false, userRepo, userCache, workspaceId);
    };

    /** The content as `messages.content` stores it, and the users it mentions, for `senderId`. */
    const storedContent = async (content: ImportedSlackContent, senderId: string, filesImported: boolean) => {
      // Guests may only mention people in the channel (conversationService's guest rule, applied where the text is).
      const sender = await userRepo.findById(senderId);
      let guestAllowedUserIds: string[] | null = null;
      if (sender?.role === WorkspaceRole.GUEST) {
        channelParticipantIds ??= new Set((await participantRepo.getChannelParticipants(channelId)).map(p => p.userId));
        guestAllowedUserIds = [...channelParticipantIds];
      }
      const [result] = await ingestHeld(
        workspaceId,
        'slackImportedMessage',
        { body: content.body, fileNames: filesImported ? [] : content.fileNames },
        {
          isBotContext: content.isBotContext,
          mentions: content.mentions,
          huddleNames: content.huddleNames,
          emojis: content.emojis,
          guestAllowedUserIds,
        },
      );
      const stored = result!.values.content;
      const allowed = guestAllowedUserIds ? new Set(guestAllowedUserIds) : null;
      return { content: stored, mentionedUserIds: allowed ? content.mentionedUserIds.filter(id => allowed.has(id)) : content.mentionedUserIds };
    };

    const uploadedFiles = (files: ImportedSlackFile[]): UploadedFileResult[] =>
      files.map(file => ({
        originalName: file.name,
        fileName: file.storedFilename,
        fileSize: file.size,
        mimeType: file.mimeType,
        fileUrl: file.storedPath,
        metadata: { gcsPath: file.storedPath },
      }));

    const findConversationByThread = async (externalThreadId: string): Promise<string | null> => {
      const existing = await externalMessageRepo.findByThreadId(externalSourceId, externalThreadId, ExternalEntityType.MESSAGE);
      if (!existing?.entityId) return null;
      return (await messageRepo.findById(existing.entityId))?.conversationId || null;
    };

    const ingestMessage = async (
      externalId: string,
      externalThreadId: string,
      item: ImportedSlackAuthor & { content: ImportedSlackContent; files: ImportedSlackFile[]; isPinned?: boolean },
      replyBroadcast?: boolean,
    ): Promise<void> => {
      const senderId = await resolveSender(item);
      const createdAt = parseSlackTimestamp(externalId);
      const files = uploadedFiles(item.files);
      const stored = await storedContent(item.content, senderId, files.length > 0);

      const existingConversationId = await findConversationByThread(externalThreadId);
      let messageId: string;
      if (!existingConversationId) {
        const result = await conversationService.createConversationWithMessage({
          channelId,
          userId: senderId,
          storedContent: stored,
          msgType: MessageType.USER,
          uploadedFiles: files,
          isBot: false,
          createdAt,
          isAddingParticipant: false,
          pinned: item.isPinned || false,
          suppressAutomations: true, // migrated history must never fire workflows/automations
          isMigrationImport: true, // FILE_CONTENT_ENABLED=false ⇒ attachments feed metadata-only
        });
        messageId = result.message.messageId;
      } else {
        const result = await conversationService.addMessageToConversation({
          conversationId: existingConversationId,
          userId: senderId,
          storedContent: stored,
          msgType: MessageType.USER,
          uploadedFiles: files,
          replyBroadcast: replyBroadcast ?? false,
          isBot: false,
          lastActivityAt: createdAt,
          createdAt,
          isAddingParticipant: false,
          markParticipantsRead: true,
          suppressAutomations: true, // migrated history must never fire workflows/automations
          isMigrationImport: true, // FILE_CONTENT_ENABLED=false ⇒ attachments feed metadata-only
        });
        messageId = result.message.messageId;
      }

      await externalMessageRepo.create({
        externalSourceId,
        externalId,
        externalThreadId,
        entityId: messageId,
        direction: MessageDirection.INCOMING,
      });
    };

    let progress = 0;
    for (const message of messages) {
      if (++progress % 200 === 0) onProgress?.();
      try {
        // A parent already imported (an earlier run stopped mid-thread) is not re-inserted, but its replies are
        // still back-filled below: each reply is de-duplicated on its own, so re-running is idempotent.
        if (!(await externalMessageRepo.findByExternalId(externalSourceId, message.externalId))) {
          await ingestMessage(message.externalId, message.externalId, message);
        }
        for (const reply of message.replies ?? []) {
          try {
            if (await externalMessageRepo.findByExternalId(externalSourceId, reply.externalThreadId)) continue;
            await ingestMessage(reply.externalThreadId, message.externalId, reply, reply.showInChannel ?? false);
          } catch (error) {
            errorDetails.push(`Failed to ingest reply ${reply.externalThreadId}: ${errorMessage(error)}`);
            logger.error('[IngestSlack] Reply ingestion failed', { replyId: reply.externalThreadId, error: errorMessage(error) });
          }
        }
      } catch (error) {
        errorDetails.push(`Failed to ingest message ${message.externalId}: ${errorMessage(error)}`);
        logger.error('[IngestSlack] Message ingestion failed', { externalId: message.externalId, error: errorMessage(error) });
      }
      // Pace DB writes / Vespa-queue jobs when the caller asks (self-serve migration).
      if (interMessageDelayMs > 0) await new Promise(resolve => setTimeout(resolve, interMessageDelayMs));
    }

    logger.info('[IngestSlack] Ingestion completed (gateway format)', { totalMessages: messages.length, errors: errorDetails.length });

    const channel = await channelRepo.findById(channelId);
    if (channel && !(channel as { isMigrated?: boolean }).isMigrated) {
      await channelRepo.update(channelId, { isMigrated: true });
      logger.info('analytics_event', {
        event: 'channel_migrated',
        timestamp: new Date().toISOString(),
        channelId,
        channelName: channel.name,
        channelProjectName: null,
        sourceType: 'slack',
      });
    }

    return { success: errorDetails.length === 0, ...(errorDetails.length ? { errorDetails } : {}) };
  } catch (error) {
    logger.error('[IngestSlack] Fatal error during ingestion (gateway format)', {
      error: errorMessage(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    return { success: false, errorDetails: [`Fatal error: ${errorMessage(error)}`] };
  }
}
