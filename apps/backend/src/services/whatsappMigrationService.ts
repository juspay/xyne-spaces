import { ChannelRole, ExternalEntityType, MessageDirection, MessageType, WorkspaceRole } from '@xyne/shared';
import { UnreadableString } from '@xyne/spec';
import { runIngestParser, slugifyWhatsAppChatName, textHash, whatsappChatValue, whatsappContactsValue, whatsappNameKey } from '@xyne/transform';
import { DatabaseClient } from '@/database/client';
import { withWorkspaceScope } from '@/database/tenant/context';
import { ChannelParticipantRepository } from '@/database/repositories/channelParticipantRepository';
import { ExternalSourceRepository } from '@/database/repositories/externalSourceRepository';
import { ExternalMessageRepository } from '@/database/repositories/externalMessageRepository';
import { UserRepository } from '@/database/repositories/users';
import { decrypt, encrypt } from '@/services/encryptionService';
import { getEncryptionProvider } from '@/services/encryption';
import { ingestHeld } from '@/services/encryption/sealedBuilder';
import { conversationService } from '@/services/conversationService';
import type { UploadedFileResult } from '@/services/fileUploadService';
import { getStorageService, storageService } from '@/services/storage';
import { SafeStorageService } from '@/services/storage/safeStorageService';
import { logger } from '@/utils/logger';
import { resolveWhatsAppUsers, type WhatsAppNameEmailMapping } from '@/services/whatsapp/userResolver';
import { queueWhatsAppChannelVespaJob } from '@/services/whatsapp/vespa';
import { stagedWhatsAppExports, type StagedWhatsAppExport, type StagedWhatsAppMedia } from '@/services/whatsapp/stagedExports';
import {
  requireEncryptionServiceReads,
  whatsappChatRecords,
  whatsappMessageTime,
  type ChatMessageRecord,
  type ChatReadStatus,
  type WhatsAppChatSummary,
} from '@/services/whatsapp/chatRecords';
import { whatsAppMigrationProgressService } from '@/services/whatsappMigrationProgressService';
import {
  queueJiraPurgeAttachmentVespaDeleteJob,
  queueJiraPurgeMessageVespaDeleteJob,
} from '@/services/jira/vespa';
import { purgeImportTx } from '@/bypassAcl/transactions/whatsappMigrationService';
import { purgeImportTx2 } from '@/bypassAcl/transactions/whatsappMigrationService';

export const db = DatabaseClient.getInstance();
const externalSourceRepository = new ExternalSourceRepository();
const externalMessageRepository = new ExternalMessageRepository();
const channelParticipantRepository = new ChannelParticipantRepository();
const userRepository = new UserRepository();

const MAX_WHATSAPP_MUTATIONS_PER_SECOND = 50;
/** Messages whose earlier import is looked up at once. */
const DEDUPE_BATCH = 500;
const PROGRESS_EVERY = 50;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function createMutationBatchLimiter(batchSize: number, sleepMs: number): () => Promise<void> {
  let processedInBatch = 0;
  return async () => {
    processedInBatch += 1;
    if (processedInBatch >= batchSize) {
      processedInBatch = 0;
      await sleep(sleepMs);
    }
  };
}

/** What an import would bring in, from the chat's facts: its text and file names stay encrypted. */
export interface WhatsAppMigrationPreviewResult {
  chatName: UnreadableString | null;
  participants: UnreadableString[];
  messageCount: number;
  mediaReferenceCount: number;
  mediaFilesFound: number;
  missingMediaRefs: UnreadableString[];
  dateRange: { start: string; end: string } | null;
  unresolvedNames: UnreadableString[];
  warnings: string[];
}

/** A staged chat's preview, or how far reading it got. */
export interface WhatsAppStagedPreview {
  status: ChatReadStatus['status'];
  progress: { piecesRead: number; piecesTotal: number };
  preview: WhatsAppMigrationPreviewResult | null;
  error: string | null;
}

export interface WhatsAppMigrationExecuteInput {
  stagedFileId: string;
  targetChannelId: string;
  mappings: WhatsAppNameEmailMapping[];
  actorUserId: string;
  workspaceId: string;
  createMissingUsers?: boolean;
}

export interface WhatsAppImportSourceSummary {
  externalSourceId: string;
  displayName: string;
  channelId: string;
  /** As stored: encrypted for imports made since chats are imported encrypted. */
  chatName: string | null;
  createdAt: string;
  importedMessageCount: number;
  attachmentCount: number;
}

export interface WhatsAppPurgeImportResult {
  dryRun: boolean;
  stats: {
    externalSourceId: string;
    displayName: string;
    channelId: string;
    externalMessageCount: number;
    importedMessageCount: number;
    attachmentCount: number;
    conversationCount: number;
    repliedConversationCount: number;
  };
  result?: {
    deletedExternalMessages: number;
    hardDeletedMessages: number;
    softDeletedMessages: number;
    deletedAttachments: number;
    deletedConversations: number;
  };
}

type WhatsAppPurgePreviewData = {
  externalSource: {
    id: string;
    displayName: string;
    channelId: string | null;
  };
  externalMessageCount: number;
  messageIds: string[];
  messageRows: Array<{
    messageId: string;
    conversationId: string;
    createdAt: Date;
  }>;
  attachmentRows: Array<{
    id: string;
    entityId: string;
    url: string;
    thumbnailUrl: string | null;
  }>;
  conversationIds: string[];
  repliedConversationCount: number;
};

/** The import's people: who each sender and mapped name is in Xyne, and who is not. */
type ResolvedParticipants = {
  /** By name key: the users a mention can render as, and the senders' users. */
  usersByKey: Record<string, { userId: string; displayName: string }>;
  /** A phone-number sender's user, by its key. */
  userIdByPhoneKey: Map<string, string>;
  /** Participants that resolve to no user: names as written, a phone number as its stored value. */
  unresolved: string[];
};

/**
 * Resolves the chat's senders and mentioned people through the mapping (the only way a WhatsApp
 * name becomes a user). A sender that is a phone number is matched to the mapping by keyed hash,
 * since only its hash is readable.
 */
async function resolveParticipants(
  summary: WhatsAppChatSummary,
  mappings: WhatsAppNameEmailMapping[],
  workspaceId: string,
  createMissingUsers: boolean,
): Promise<ResolvedParticipants> {
  const mappingNameByKey = new Map(mappings.map(mapping => [textHash(whatsappNameKey(mapping.whatsappName)), mapping.whatsappName]));
  const phoneNameByKey = new Map<string, string>();
  const unresolved: string[] = [];
  for (const { key, value } of summary.phoneSenders) {
    const name = mappingNameByKey.get(key);
    if (name) phoneNameByKey.set(key, name);
    else unresolved.push(value);
  }
  const participantNames = [...new Set([...summary.senders, ...summary.mentionedParticipants, ...phoneNameByKey.values()])];
  const { resolvedUsersByName, unresolvedNames } = await resolveWhatsAppUsers({ workspaceId, participantNames, mappings, createMissingUsers });
  const usersByKey = Object.fromEntries([...resolvedUsersByName].map(([key, user]) => [key, { userId: user.userId, displayName: user.displayName }]));
  const userIdByPhoneKey = new Map<string, string>();
  for (const [key, name] of phoneNameByKey) {
    const user = usersByKey[whatsappNameKey(name)];
    if (user) userIdByPhoneKey.set(key, user.userId);
  }
  return { usersByKey, userIdByPhoneKey, unresolved: [...unresolvedNames, ...unresolved] };
}

/** The staged files a message's file reference matches, by keyed hash. */
function mediaByKey(stage: StagedWhatsAppExport): Map<string, StagedWhatsAppMedia[]> {
  const byKey = new Map<string, StagedWhatsAppMedia[]>();
  for (const media of stage.media) {
    for (const key of media.keys) byKey.set(key, [...(byKey.get(key) ?? []), media]);
  }
  return byKey;
}

/** The mapping's names: which mentions the chat is read for. */
const mentionNamesOf = (mappings: WhatsAppNameEmailMapping[]): string[] => mappings.map(mapping => mapping.whatsappName);

/** The text of a staged shared-contact file, as the message that refers to it shows it: read where its plaintext may be. */
async function stagedContactsText(stage: StagedWhatsAppExport, media: StagedWhatsAppMedia): Promise<string | null> {
  const storage = getStorageService();
  const layout = storage instanceof SafeStorageService ? await storage.encryptedLayout(media.path) : null;
  if (storage instanceof SafeStorageService && layout) {
    requireEncryptionServiceReads();
    for await (const whole of storage.storedContainerRuns(media.path, Number.MAX_SAFE_INTEGER)) {
      const [result] = await getEncryptionProvider().ingest({
        workspaceId: stage.workspaceId,
        requests: [{ parser: 'whatsappContacts', file: { header: Buffer.from(whole.header).toString('base64'), chunks: whole.chunks } }],
      });
      return result!.items[0]?.values[whatsappContactsValue.text] ?? null;
    }
    return null;
  }
  const text = (await storage.getFileBuffer(media.path)).toString('utf8');
  return runIngestParser('whatsappContacts', text, {}).items[0]?.values[whatsappContactsValue.text] ?? null;
}

/**
 * The import's source in the channel. Its name is keyed by the chat's slug hash (`whatsapp-<channel>-<hash>`);
 * a source an earlier import made (`whatsapp-<channel>-<slug>`, the name readable) is found by hashing its
 * slug, so importing the same chat again adds to it.
 */
async function ensureWhatsAppExternalSource(
  targetChannelId: string,
  stage: StagedWhatsAppExport,
): Promise<{ externalSourceId: string; created: boolean; sourceName: string }> {
  const prefix = `whatsapp-${targetChannelId}-`;
  const slugKey = stage.chatSlugKey ?? textHash(slugifyWhatsAppChatName('chat'));
  const existing = await db.externalSource.findMany({
    where: { sourceType: 'whatsapp', name: { startsWith: prefix } },
    select: { id: true, name: true },
  });
  const earlier = existing.find(source => source.name === `${prefix}${slugKey}` || textHash(source.name.slice(prefix.length)) === slugKey);
  const credentials = encrypt(JSON.stringify({ archiveType: 'zip', importedAt: new Date().toISOString(), chatName: stage.chatName }));
  if (earlier) {
    await externalSourceRepository.update(earlier.id, { channelId: targetChannelId, isActive: true, credentials });
    return { externalSourceId: earlier.id, created: false, sourceName: earlier.name };
  }
  const sourceName = `${prefix}${slugKey}`;
  const created = await externalSourceRepository.create({
    name: sourceName,
    sourceType: 'whatsapp',
    displayName: 'WhatsApp Import',
    channelId: targetChannelId,
    credentials,
  });
  return { externalSourceId: created.id, created: true, sourceName };
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class WhatsAppMigrationService {
  async listImportSources(params: {
    workspaceId: string;
    targetChannelId: string;
  }): Promise<WhatsAppImportSourceSummary[]> {
    const channel = await db.channel.findFirst({
      where: {
        id: params.targetChannelId,
        workspaceId: params.workspaceId,
      },
      select: { id: true },
    });
    if (!channel) {
      throw new Error('Target channel not found for workspace');
    }

    const sources = await db.externalSource.findMany({
      where: {
        sourceType: 'whatsapp',
        channelId: params.targetChannelId,
      },
      select: {
        id: true,
        displayName: true,
        channelId: true,
        createdAt: true,
        credentials: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    const sourceIds = sources.map(source => source.id);
    const externalMessages = sourceIds.length
      ? await db.externalMessage.findMany({
          where: {
            externalSourceId: { in: sourceIds },
            entityType: ExternalEntityType.MESSAGE,
          },
          select: {
            externalSourceId: true,
            entityId: true,
          },
        })
      : [];
    const externalMessagesBySourceId = new Map<string, Array<{ entityId: string | null }>>();
    for (const mapping of externalMessages) {
      const existing = externalMessagesBySourceId.get(mapping.externalSourceId) || [];
      existing.push({ entityId: mapping.entityId });
      externalMessagesBySourceId.set(mapping.externalSourceId, existing);
    }

    const messageIds = externalMessages
      .map(mapping => mapping.entityId)
      .filter((value): value is string => typeof value === 'string' && value.length > 0);
    const uniqueMessageIds = [...new Set(messageIds)];
    const attachmentCountsByMessageId = new Map<string, number>();

    if (uniqueMessageIds.length > 0) {
      const attachments = await db.messageAttachment.findMany({
        where: {
          entityId: { in: uniqueMessageIds },
        },
        select: { entityId: true },
      });

      for (const attachment of attachments) {
        attachmentCountsByMessageId.set(
          attachment.entityId,
          (attachmentCountsByMessageId.get(attachment.entityId) || 0) + 1,
        );
      }
    }

    return sources.map(source => {
      const sourceMappings = externalMessagesBySourceId.get(source.id) || [];
      let chatName: string | null = null;
      try {
        const credentials = JSON.parse(
          source.credentials ? decrypt(String(source.credentials)) : '{}',
        ) as {
          chatName?: string | null;
        };
        chatName = credentials.chatName?.trim() || null;
      } catch {
        chatName = null;
      }

      const importedMessageCount = sourceMappings.length;
      const attachmentCount = sourceMappings.reduce(
        (sum, mapping) => sum + (mapping.entityId ? attachmentCountsByMessageId.get(mapping.entityId) || 0 : 0),
        0,
      );

      return {
        externalSourceId: source.id,
        displayName: source.displayName,
        channelId: source.channelId || params.targetChannelId,
        chatName,
        createdAt: source.createdAt.toISOString(),
        importedMessageCount,
        attachmentCount,
      };
    });
  }

  /**
   * A staged chat's preview for `mappings`, from its facts: reading the chat (in the background) on
   * the first call for the mapping's names, the preview once it is read.
   */
  async preview(params: { stagedFileId: string; workspaceId: string; mappings: WhatsAppNameEmailMapping[] }): Promise<WhatsAppStagedPreview> {
    const stage = await stagedWhatsAppExports.require(params.stagedFileId, params.workspaceId);
    const mentionNames = mentionNamesOf(params.mappings);
    const read = await whatsappChatRecords.ensure(stage, mentionNames);
    const progress = { piecesRead: read.piecesRead, piecesTotal: read.piecesTotal };
    if (read.status !== 'ready') return { status: read.status, progress, preview: null, error: read.error };
    const summary = await whatsappChatRecords.summary(stage, mentionNames);
    return { status: 'ready', progress, preview: await this.buildPreview(stage, summary, params.mappings, params.workspaceId), error: null };
  }

  private async buildPreview(
    stage: StagedWhatsAppExport,
    summary: WhatsAppChatSummary,
    mappings: WhatsAppNameEmailMapping[],
    workspaceId: string,
  ): Promise<WhatsAppMigrationPreviewResult> {
    const resolution = await resolveParticipants(summary, mappings, workspaceId, false);
    const staged = mediaByKey(stage);
    let mediaFilesFound = 0;
    let contactFiles = 0;
    const missingMediaRefs: UnreadableString[] = [];
    for (const { key, value } of summary.mediaRefs) {
      const matches = staged.get(key) ?? [];
      if (matches.length === 0) {
        missingMediaRefs.push(UnreadableString.make(value));
        continue;
      }
      mediaFilesFound += 1;
      if (matches.some(media => media.vcf)) contactFiles += 1;
    }
    const range = summary.range[summary.dayFirst ? 'dayFirst' : 'monthFirst'];

    const warnings: string[] = [];
    if (summary.systemCount > 0) warnings.push(`${summary.systemCount} system message(s) will be skipped during import`);
    if (summary.editedCount > 0) warnings.push(`${summary.editedCount} edited message(s) detected and will be flagged in metadata`);
    if (summary.omittedCount > 0) {
      warnings.push(`${summary.omittedCount} omitted media message(s) detected; original media cannot be recovered from export`);
    }
    if (contactFiles > 0) warnings.push(`${contactFiles} VCF contact attachment(s) detected and will be imported with parsed contact details`);
    if (missingMediaRefs.length > 0) warnings.push(`${missingMediaRefs.length} media reference(s) have no matching file in archive`);

    return {
      chatName: stage.chatName === null ? null : UnreadableString.make(stage.chatName),
      participants: [...summary.senders, ...summary.phoneSenders.map(sender => sender.value)].map(UnreadableString.make),
      messageCount: summary.messageCount,
      mediaReferenceCount: summary.mediaReferenceCount,
      mediaFilesFound,
      missingMediaRefs,
      dateRange: range ? { start: new Date(range.min).toISOString(), end: new Date(range.max).toISOString() } : null,
      unresolvedNames: resolution.unresolved.map(UnreadableString.make),
      warnings,
    };
  }

  /**
   * Imports a staged chat into a channel (the job `jobId`, created by the caller): reads it if
   * the mapping's reading is not done, resolves its people, then writes each message from its
   * record, its content composed by the encryption service, its files the staged ones. The job
   * record holds counts, never names.
   */
  async execute(jobId: string, input: WhatsAppMigrationExecuteInput): Promise<void> {
    let stage: StagedWhatsAppExport | null = null;
    try {
      stage = await stagedWhatsAppExports.require(input.stagedFileId, input.workspaceId);
      const mentionNames = mentionNamesOf(input.mappings);
      await whatsAppMigrationProgressService.patchJob(jobId, { status: 'running', phase: 'parsing', chatName: stage.chatName });
      const summary = await whatsappChatRecords.summary(stage, mentionNames);

      const staged = mediaByKey(stage);
      const unmatchedMediaCount = summary.mediaRefs.filter(ref => !staged.has(ref.key)).length;
      const initialWarnings: string[] = [];
      if (summary.systemCount > 0) initialWarnings.push(`${summary.systemCount} system message(s) skipped`);
      if (summary.editedCount > 0) initialWarnings.push(`${summary.editedCount} edited message(s) detected`);
      if (summary.omittedCount > 0) initialWarnings.push(`${summary.omittedCount} omitted media message(s) cannot be recovered from export`);
      if (unmatchedMediaCount > 0) initialWarnings.push(`${unmatchedMediaCount} media reference(s) have no matching file in archive`);
      await whatsAppMigrationProgressService.patchJob(jobId, {
        totalMessages: summary.messageCount,
        totalMedia: summary.mediaReferenceCount,
        phase: 'resolving_users',
        warnings: initialWarnings,
      });

      const channel = await db.channel.findUnique({
        where: { id: input.targetChannelId },
        select: { id: true, workspaceId: true },
      });
      if (!channel) throw new Error('Target channel not found');

      const people = await resolveParticipants(summary, input.mappings, channel.workspaceId, input.createMissingUsers !== false);
      if (people.unresolved.length > 0) {
        await whatsAppMigrationProgressService.patchJob(jobId, {
          unresolvedCount: people.unresolved.length,
          phase: 'failed',
          status: 'failed',
          completedAt: new Date().toISOString(),
          errorMessage: `${people.unresolved.length} WhatsApp participant(s) are not in the mapping or have no user: preview the import to see them`,
        });
        return;
      }

      const externalSource = await ensureWhatsAppExternalSource(input.targetChannelId, stage);
      logger.info('[WhatsAppMigration] External source ready', { jobId, externalSourceId: externalSource.externalSourceId, created: externalSource.created });
      await whatsAppMigrationProgressService.patchJob(jobId, { phase: 'importing_messages', warnings: initialWarnings });

      const counts = await this.importMessages(jobId, stage, summary, input, people, staged, externalSource.externalSourceId);

      await whatsAppMigrationProgressService.patchJob(jobId, { phase: 'indexing' });
      if (counts.importedUserIds.size > 0) {
        await channelParticipantRepository.addParticipantsBatch(input.targetChannelId, [...counts.importedUserIds], ChannelRole.MEMBER, false, new Date());
        queueWhatsAppChannelVespaJob(input.targetChannelId, [...counts.importedUserIds][0] || input.actorUserId, channel.workspaceId);
      }

      await stagedWhatsAppExports.markConsumed(stage);
      await stagedWhatsAppExports.dropChat(stage);
      await whatsappChatRecords.drop(stage);
      await stagedWhatsAppExports.dropMedia(stage, stage.media.filter(media => !counts.attachedPaths.has(media.path)).map(media => media.path));

      await whatsAppMigrationProgressService.patchJob(jobId, {
        status: 'completed',
        phase: 'completed',
        completedAt: new Date().toISOString(),
        importedMessages: counts.importedMessages,
        importedMedia: counts.importedMedia,
        warnings: counts.warnings,
        result: {
          externalSourceId: externalSource.externalSourceId,
          externalSourceCreated: externalSource.created,
          importedMessages: counts.importedMessages,
          importedMedia: counts.importedMedia,
          skippedMessages: counts.skippedMessages,
          unmatchedMediaCount,
        },
      });
      logger.info('[WhatsAppMigration] Execute completed', {
        jobId,
        externalSourceId: externalSource.externalSourceId,
        importedMessages: counts.importedMessages,
        importedMedia: counts.importedMedia,
        skippedMessages: counts.skippedMessages,
      });
    } catch (error) {
      logger.error('[WhatsAppMigration] Migration job failed', error, { jobId, stagedFileId: input.stagedFileId });
      await whatsAppMigrationProgressService.patchJob(jobId, {
        status: 'failed',
        phase: 'failed',
        completedAt: new Date().toISOString(),
        errorMessage: errorText(error) || 'WhatsApp migration failed',
      });
    }
  }

  /** Writes the chat's messages (those an earlier import of it holds are skipped). */
  private async importMessages(
    jobId: string,
    stage: StagedWhatsAppExport,
    summary: WhatsAppChatSummary,
    input: WhatsAppMigrationExecuteInput,
    people: ResolvedParticipants,
    staged: Map<string, StagedWhatsAppMedia[]>,
    externalSourceId: string,
  ) {
    const counts = {
      importedMessages: 0,
      importedMedia: 0,
      skippedMessages: 0,
      importedUserIds: new Set<string>(),
      attachedPaths: new Set<string>(),
      warnings: [] as string[],
    };
    const warnings = new Set<string>();
    const mentionNames = mentionNamesOf(input.mappings);
    const contactsByPath = new Map<string, string | null>();
    let channelParticipantIds: string[] | null = null;
    const roleByUserId = new Map<string, string | null>();
    const waitForNextMutation = createMutationBatchLimiter(MAX_WHATSAPP_MUTATIONS_PER_SECOND, 1000);

    const importOne = async (record: ChatMessageRecord, createdAt: Date, externalId: string): Promise<void> => {
      const { facts, values } = record;
      const senderUserId = facts.phoneSender
        ? people.userIdByPhoneKey.get(facts.senderKey ?? '')
        : people.usersByKey[whatsappNameKey(facts.sender ?? '')]?.userId;
      if (!senderUserId) {
        warnings.add('Skipped message(s) whose sender could not be resolved');
        counts.skippedMessages += 1;
        return;
      }
      await waitForNextMutation();
      counts.importedUserIds.add(senderUserId);

      const matches = facts.mediaKey ? staged.get(facts.mediaKey) ?? [] : [];
      const contacts: string[] = [];
      for (const media of matches.filter(m => m.vcf)) {
        if (!contactsByPath.has(media.path)) contactsByPath.set(media.path, await stagedContactsText(stage, media));
        const text = contactsByPath.get(media.path);
        if (text) contacts.push(text);
      }
      const uploadedFiles: UploadedFileResult[] = matches.map(media => ({
        originalName: media.name,
        fileName: media.path.split('/').pop() ?? media.path,
        fileSize: media.size,
        mimeType: media.mimeType,
        fileUrl: media.path,
        metadata: { gcsPath: media.path, source: 'whatsapp-import' },
      }));

      if (!roleByUserId.has(senderUserId)) roleByUserId.set(senderUserId, (await userRepository.findById(senderUserId))?.role ?? null);
      let guestAllowedUserIds: string[] | null = null;
      if (roleByUserId.get(senderUserId) === WorkspaceRole.GUEST) {
        channelParticipantIds ??= (await channelParticipantRepository.getChannelParticipants(input.targetChannelId)).map(p => p.userId);
        guestAllowedUserIds = channelParticipantIds;
      }

      const [rendered] = await ingestHeld(
        input.workspaceId,
        'whatsappImportedMessage',
        {
          body: values[whatsappChatValue.body] ?? '',
          mediaRef: values[whatsappChatValue.mediaRef] ?? null,
          contacts,
        },
        {
          omitted: facts.omitted,
          hasAttachment: uploadedFiles.length > 0,
          mentionNames,
          users: people.usersByKey,
          emojis: [],
          guestAllowedUserIds,
        },
      );
      const content = rendered!.values.content;
      const mentioned = [...new Set(facts.mentions.map(name => people.usersByKey[whatsappNameKey(name)]?.userId).filter((id): id is string => Boolean(id)))];
      const allowed = guestAllowedUserIds ? new Set(guestAllowedUserIds) : null;

      const created = await conversationService.createConversationWithMessage({
        channelId: input.targetChannelId,
        userId: senderUserId,
        storedContent: { content, mentionedUserIds: allowed ? mentioned.filter(id => allowed.has(id)) : mentioned },
        uploadedFiles,
        msgType: MessageType.USER,
        createdAt,
        isAddingParticipant: false,
        messageMetadata: {
          externalSourceType: 'whatsapp',
          isSystemMessage: false,
          isEdited: facts.edited,
          isMediaOmitted: facts.omitted,
        },
      });
      await externalMessageRepository.create({
        externalSourceId,
        externalId,
        externalThreadId: externalId,
        entityId: created.message.messageId,
        direction: MessageDirection.INCOMING,
        entityType: ExternalEntityType.MESSAGE,
      });
      counts.importedMessages += 1;
      counts.importedMedia += uploadedFiles.length;
      matches.forEach(media => counts.attachedPaths.add(media.path));
      if (counts.importedMessages % PROGRESS_EVERY === 0) {
        await whatsAppMigrationProgressService.patchJob(jobId, { importedMessages: counts.importedMessages, importedMedia: counts.importedMedia, warnings: [...warnings] });
      }
    };

    /** A message's import id, keyed by its sender's hash; an earlier import's, by its readable name. */
    const ids = (record: ChatMessageRecord, createdAt: Date) => {
      const at = createdAt.toISOString();
      const { seq, senderKey, sender } = record.facts;
      return { id: `${at}::${senderKey ?? 'system'}::${seq}`, earlier: sender ? `${at}::${sender}::${seq}` : null };
    };

    let batch: ChatMessageRecord[] = [];
    const flush = async (): Promise<void> => {
      const timed = batch.map(record => {
        const createdAt = whatsappMessageTime(record.facts, summary.dayFirst);
        return { record, createdAt, ...ids(record, createdAt) };
      });
      batch = [];
      const lookup = timed.flatMap(item => (item.earlier ? [item.id, item.earlier] : [item.id]));
      const existing = new Set((await externalMessageRepository.findByExternalIds(externalSourceId, lookup)).map(mapping => mapping.externalId));
      for (const item of timed) {
        if (existing.has(item.id) || (item.earlier && existing.has(item.earlier))) {
          counts.skippedMessages += 1;
          continue;
        }
        // A failure fails the job, as before; running it again skips what was imported.
        await importOne(item.record, item.createdAt, item.id);
      }
    };
    for await (const record of whatsappChatRecords.records(stage, mentionNames)) {
      batch.push(record);
      if (batch.length >= DEDUPE_BATCH) await flush();
    }
    await flush();
    counts.warnings = [...warnings];
    return counts;
  }

  private async buildPurgePreview(params: {
    workspaceId: string;
    targetChannelId: string;
    externalSourceId: string;
  }): Promise<WhatsAppPurgePreviewData> {
    const channel = await db.channel.findFirst({
      where: {
        id: params.targetChannelId,
        workspaceId: params.workspaceId,
      },
      select: { id: true },
    });
    if (!channel) {
      throw new Error('Target channel not found for workspace');
    }

    const externalSource = await db.externalSource.findFirst({
      where: {
        id: params.externalSourceId,
        sourceType: 'whatsapp',
        channelId: params.targetChannelId,
      },
      select: {
        id: true,
        displayName: true,
        channelId: true,
      },
    });

    if (!externalSource) {
      throw new Error('WhatsApp import source not found for this channel');
    }

    const externalMessages = await db.externalMessage.findMany({
      where: {
        externalSourceId: externalSource.id,
        entityType: ExternalEntityType.MESSAGE,
      },
      select: {
        id: true,
        entityId: true,
      },
    });

    const messageIds = externalMessages
      .map(mapping => mapping.entityId)
      .filter((value): value is string => typeof value === 'string' && value.length > 0);

    const messageRows = messageIds.length
      ? await withWorkspaceScope(() => db.message.findMany({
          where: {
            messageId: { in: messageIds },
          },
          select: {
            messageId: true,
            conversationId: true,
            createdAt: true,
          },
        }))
      : [];

    const conversationIds = [...new Set(messageRows.map(message => message.conversationId))];

    const attachmentRows = messageIds.length
      ? await db.messageAttachment.findMany({
          where: {
            entityId: { in: messageIds },
          },
          select: {
            id: true,
            entityId: true,
            url: true,
            thumbnailUrl: true,
          },
        })
      : [];

    const repliedConversationCount = conversationIds.length
      ? await db.conversation.count({
          where: {
            conversationId: { in: conversationIds },
            replyCount: { gt: 0 },
          },
        })
      : 0;

    return {
      externalSource,
      externalMessageCount: externalMessages.length,
      messageIds,
      messageRows,
      attachmentRows,
      conversationIds,
      repliedConversationCount,
    };
  }

  async purgeImport(params: {
    workspaceId: string;
    actorUserId: string;
    targetChannelId: string;
    externalSourceId: string;
    dryRun?: boolean;
  }): Promise<WhatsAppPurgeImportResult> {
    const purgeData = await this.buildPurgePreview(params);
    const isDryRun = params.dryRun !== false;

    const stats = {
      externalSourceId: purgeData.externalSource.id,
      displayName: purgeData.externalSource.displayName,
      channelId: params.targetChannelId,
      externalMessageCount: purgeData.externalMessageCount,
      importedMessageCount: purgeData.messageRows.length,
      attachmentCount: purgeData.attachmentRows.length,
      conversationCount: purgeData.conversationIds.length,
      repliedConversationCount: purgeData.repliedConversationCount,
    };

    if (isDryRun) {
      logger.info('[WhatsAppMigration] Purge dry run ready', {
        targetChannelId: params.targetChannelId,
        externalSourceId: params.externalSourceId,
        stats,
      });
      return {
        dryRun: true,
        stats,
      };
    }

    logger.info('[WhatsAppMigration] Purge execution started', {
      targetChannelId: params.targetChannelId,
      externalSourceId: params.externalSourceId,
      conversationCount: purgeData.conversationIds.length,
      importedMessageCount: purgeData.messageRows.length,
      attachmentCount: purgeData.attachmentRows.length,
    });

    const attachmentsByMessageId = new Map<
      string,
      Array<{ id: string; url: string; thumbnailUrl: string | null }>
    >();
    for (const attachment of purgeData.attachmentRows) {
      const existing = attachmentsByMessageId.get(attachment.entityId) || [];
      existing.push({
        id: attachment.id,
        url: attachment.url,
        thumbnailUrl: attachment.thumbnailUrl,
      });
      attachmentsByMessageId.set(attachment.entityId, existing);
    }

    const messageRowsById = new Map(
      purgeData.messageRows.map(message => [message.messageId, message]),
    );

    const conversationIds = purgeData.conversationIds;
    const conversations = conversationIds.length
      ? await withWorkspaceScope(() => db.conversation.findMany({
          where: { conversationId: { in: conversationIds } },
          select: {
            conversationId: true,
            initialMessageId: true,
            replyCount: true,
          },
        }))
      : [];

    const allConversationMessages = conversationIds.length
      ? await withWorkspaceScope(() => db.message.findMany({
          where: { conversationId: { in: conversationIds } },
          select: {
            messageId: true,
            conversationId: true,
          },
        }))
      : [];
    // Ticket.conversation is a required relation: a conversation carrying a ticket can't be
    // hard-deleted (Prisma Client throws P2014), so its root is tombstoned instead.
    const ticketedConversationIds = new Set(
      conversationIds.length
        ? (
            await withWorkspaceScope(async () => await db.ticket.findMany({
              where: { conversationId: { in: conversationIds } },
              select: { conversationId: true },
            }))
          ).map(ticket => ticket.conversationId)
        : [],
    );

    const messagesByConversationId = new Map<string, string[]>();
    for (const row of allConversationMessages) {
      const existing = messagesByConversationId.get(row.conversationId) || [];
      existing.push(row.messageId);
      messagesByConversationId.set(row.conversationId, existing);
    }

    let deletedExternalMessages = 0;
    let hardDeletedMessages = 0;
    let softDeletedMessages = 0;
    let deletedAttachments = 0;
    let deletedConversations = 0;
    const waitForNextMutation = createMutationBatchLimiter(MAX_WHATSAPP_MUTATIONS_PER_SECOND, 1000);

    for (const conversation of conversations) {
      const conversationMessageIds = messagesByConversationId.get(conversation.conversationId) || [];
      const importedMessageIdsInConversation = conversationMessageIds.filter(messageId =>
        messageRowsById.has(messageId),
      );

      for (const messageId of importedMessageIdsInConversation) {
        await waitForNextMutation();
        const otherMessages = conversationMessageIds.filter(id => id !== messageId);
        const hasTicket = ticketedConversationIds.has(conversation.conversationId);
        const shouldSoftDelete =
          conversation.initialMessageId === messageId && (otherMessages.length > 0 || hasTicket);
        const shouldDeleteConversation = otherMessages.length === 0 && !hasTicket;
        const attachments = attachmentsByMessageId.get(messageId) || [];

        await purgeImportTx(attachments, messageId, shouldSoftDelete, shouldDeleteConversation, conversation);

        for (const attachment of attachments) {
          deletedAttachments += 1;
          queueJiraPurgeAttachmentVespaDeleteJob(attachment.id, params.actorUserId, params.workspaceId);
          try {
            if (attachment.url) {
              await storageService.deleteFile(attachment.url);
            }
            if (attachment.thumbnailUrl) {
              await storageService.deleteFile(attachment.thumbnailUrl);
            }
          } catch (error) {
            logger.warn('[WhatsAppMigration] Failed to cleanup attachment blob during purge', {
              attachmentId: attachment.id,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }

        queueJiraPurgeMessageVespaDeleteJob(messageId, params.actorUserId, params.workspaceId);
        if (shouldSoftDelete) {
          softDeletedMessages += 1;
        } else {
          hardDeletedMessages += 1;
          if (shouldDeleteConversation) {
            deletedConversations += 1;
          }
        }

        if ((hardDeletedMessages + softDeletedMessages) % 50 === 0) {
          logger.info('[WhatsAppMigration] Purge progress', {
            targetChannelId: params.targetChannelId,
            externalSourceId: params.externalSourceId,
            processedMessages: hardDeletedMessages + softDeletedMessages,
            deletedAttachments,
          });
        }
      }
    }

    if (purgeData.externalSource.id) {
      const sourceId = purgeData.externalSource.id;
      const result = await purgeImportTx2(sourceId);
      deletedExternalMessages = result;
    }

    logger.info('[WhatsAppMigration] Purge execution completed', {
      targetChannelId: params.targetChannelId,
      externalSourceId: params.externalSourceId,
      deletedExternalMessages,
      hardDeletedMessages,
      softDeletedMessages,
      deletedAttachments,
      deletedConversations,
    });

    return {
      dryRun: false,
      stats,
      result: {
        deletedExternalMessages,
        hardDeletedMessages,
        softDeletedMessages,
        deletedAttachments,
        deletedConversations,
      },
    };
  }

}

export const whatsAppMigrationService = new WhatsAppMigrationService();
