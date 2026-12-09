import { DatabaseClient } from '@/database/client';
import { currentWorkspaceId } from '@/database/tenant/context';
import { config } from '@/config/env';
import { TicketRepository } from '@/database/repositories/ticketRepository';
import { ExternalSourceRepository } from '@/database/repositories/externalSourceRepository';
import { encrypt } from '@/services/encryptionService';
import { dualWriteTicketTags } from '@/services/ticketTagDualWriteService';
import { logger } from '@/utils/logger';
import { resolveFormFieldDefinitionsForForm } from '@/utils/fieldDefinition';
import { EntitySequenceService } from '@/services/entitySequenceService';
import { randomUUID } from 'crypto';
import { BaseTicketType, ActivityType, AttachmentEntityType, ConversationParticipation, ExternalEntityType, FormContextType, FormEntityType, FormFieldType, MessageDirection, MessageType, TicketPriority, TicketReferenceRelation, TicketStatusV2, assertFormFieldType } from '@xyne/shared';
import { importedTextTemplate, initialMessageMdTemplate, UnreadableString, type ComposeInputs, type ComposeResult } from '@xyne/spec';
import { adfMentionKey, isOpaqueImportString, isSmartValuePlaceholder, jiraCommentValue, jiraCustomFieldKinds, jiraIssueValue, type AdfMention } from '@xyne/transform';
import {
  JiraMigrationClient,
  type JiraAttachmentRecord,
  type JiraCommentRecord,
  type JiraIssueRecord,
} from '@/services/jira/client';
import { JiraUserResolver, type UnresolvedJiraUser } from '@/services/jira/userResolver';
import { getCachedJiraUserEmailMappings } from '@/services/jira/jiraUserMapCsv';
import { UserRepository } from '@/database/repositories/users';
import { jiraMigrationProjectIndexService, type JiraMigrationFilters } from '@/services/jiraMigrationProjectIndexService';
import { writeFile } from 'fs/promises';
import {
  queueJiraImportAttachmentVespaJob,
  queueJiraImportMessageVespaJob,
  queueJiraImportTicketVespaJob,
} from '@/services/jira/vespa';
import {
  syncConversationTicketMdFromPrismaTicket,
} from '@/utils/ticketMd';
import { processIssuesChunkTx } from '@/bypassAcl/transactions/jiraMigrationImportService';
import { runWithDekPassthrough } from '@/services/encryption';
import { composeSafe, ingestHeld } from '@/services/encryption/sealedBuilder';
import {
  createFormEntityValue,
  createFormEntityValues,
  findFormEntityValue,
  findFormEntityValueKeys,
  type NewFormEntityValue,
  type StoredFormText,
  updateFormEntityValue,
} from '@/database/repositories/formEntityValueRepository';

type JiraFieldDefinition = {
  id: string;
  name: string;
  schema?: {
    type?: string;
    items?: string;
    custom?: string;
  };
};

export type JiraUser = {
  accountId?: string;
  displayName?: string;
  emailAddress?: string;
};

type JiraAttachment = JiraAttachmentRecord;

type JiraComment = JiraCommentRecord;

type JiraCommentMediaRef = {
  mediaId: string;
  width?: number;
  height?: number;
};

type JiraCommentAttachmentMatch = {
  mediaRef: JiraCommentMediaRef;
  attachment: JiraAttachment;
  score: number;
};

type JiraIssueLink = {
  id?: string;
  type?: {
    name?: string;
    inward?: string;
    outward?: string;
  };
  inwardIssue?: { id: string; key: string };
  outwardIssue?: { id: string; key: string };
};

/**
 * An issue as read through `jiraIssues`: `fields` is its readable view (people, statuses, labels,
 * dates, links, readable custom fields), `values` its texts as their columns store them.
 */
export type JiraIssue = JiraIssueRecord;

type CachedTicketRecord = {
  id: string;
  conversationId: string | null;
  xyneId: string | null;
  title: string;
  description: UnreadableString | null;
  createdBy: string;
  assignedTo: string | null;
  workspaceId: string;
};

export interface JiraMigrationExecuteInput {
  jiraProjectKey: string;
  targetProjectId: string;
  targetBoardId: string;
  targetChannelId: string;
  jiraBoardId?: number;
  jiraBoardName?: string;
  issueKeys?: string[];
  dateFrom?: string;
  filters?: JiraMigrationFilters;
  statusV2Mappings: Record<string, string>;
  skipCustomFieldIds?: string[];
  jiraStatusSequence?: string[];
  excludedStageNames?: string[];
  // Optional: manual resolution overrides for Jira users (before fallbackUserId).
  // Keys can be "displayName:<value>", "accountId:<value>", "emailAddress:<value>", or raw displayName.
  userEmailMappings?: Record<string, string>;
}

export interface JiraMigrationResolveUsersInput {
  jiraProjectKey: string;
  issueKeys?: string[];
  dateFrom?: string;
  includeComments?: boolean;
  includeAttachments?: boolean;
  userEmailMappings?: Record<string, string>;
  nextPageToken?: string | null;
  pageSize?: number;
  jiraBoardId?: number;
  boardStartAt?: number;
}

export interface JiraMigrationResolveUsersResult {
  jiraProjectKey: string;
  nextPageToken: string | null;
  hasNextPage: boolean;
  boardNextStartAt: number | null;
  totalIssuesScanned: number;
  jiraUsersSeen: number;
  resolvedUsers: number;
  resolvedUserMappings: Array<{
    jiraUserKey: string;
    displayName: string | null;
    accountId: string | null;
    emailAddress: string | null;
    resolvedUserId: string;
    resolvedEmail: string | null;
  }>;
  resolvedUserMappingsTruncated: boolean;
  unresolvedUsers: UnresolvedJiraUser[];
}

export interface JiraMigrationIssueResult {
  issueKey: string;
  summary: string;
  status: 'completed' | 'partial' | 'failed';
  failedStep: 'ticket' | 'ticket_resolution' | 'external_mapping' | 'form_values' | 'comments' | 'attachments' | 'comment_attachments' | null;
  errors: string[];
}

export interface JiraMigrationExecuteResult {
  jiraProjectKey: string;
  externalSourceCreated: boolean;
  externalSourceId?: string;
  importedTickets: number;
  skippedTickets: number;
  importedComments: number;
  skippedComments: number;
  importedAttachments: number;
  skippedAttachments: number;
  createdBoardCustomFields: number;
  reusedBoardCustomFields: number;
  linkedTickets: number;
  createdSubTickets: number;
  unresolvedUsers: UnresolvedJiraUser[];
  issueResults: JiraMigrationIssueResult[];
  warnings: string[];
}

export interface JiraMigrationProgressUpdate {
  totalIssues: number;
  processedIssues: number;
  importedTickets: number;
  skippedTickets: number;
  importedComments: number;
  skippedComments: number;
  importedAttachments: number;
  skippedAttachments: number;
  currentIssueKey: string | null;
  currentStep: string | null;
  stageSequence: Array<{ sequenceNumber: number; name: string; defaultTicketStatusV2: TicketStatusV2 }>;
  warnings: string[];
  issueResult?: JiraMigrationIssueResult;
}

export const db = DatabaseClient.getInstance();

const BOARD_FIELD_TYPE_MAP: Record<string, string> = {
  string: 'STRING',
  number: 'NUMBER',
  date: 'DATE',
  datetime: 'DATE',
  option: 'SINGLE_SELECT',
  array: 'MULTI_SELECT',
  user: 'USER',
  boolean: 'BOOLEAN',
};

const sanitizeFieldName = (value: string): string =>
  value
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[^\w\s-]/g, '')
    .trim();

const normalize = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '');

const JIRA_CUSTOM_FIELD_NAME_SKIP_PATTERNS = [
  'rank',
  'epiclink',
  'epiclinkdeprecated',
  'development',
  'timeinstatus',
  'charttimeinstatus',
  'requiredfields',
  'go-livechecklist',
  'golivechecklist',
  'checklistsheet',
];

const JIRA_CUSTOM_FIELD_CUSTOM_SCHEMA_SKIP_PATTERNS = [
  'lexorank',
  'epiclink',
  'development',
  'timeinstatus',
];


const extractMeaningfulJiraCustomFieldValues = (value: unknown): string[] => {
  if (value === null || value === undefined) return [];

  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed &&
      !isOpaqueImportString(trimmed) &&
      !isSmartValuePlaceholder(trimmed)
      ? [trimmed]
      : [];
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return [String(value)];
  }

  if (Array.isArray(value)) {
    return [...new Set(value.flatMap(item => extractMeaningfulJiraCustomFieldValues(item)).filter(Boolean))];
  }

  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;

    const directCandidates = [obj.displayName, obj.name, obj.value, obj.label]
      .filter((candidate): candidate is string => typeof candidate === 'string')
      .map(candidate => candidate.trim())
      .filter(
        candidate =>
          candidate &&
          !isOpaqueImportString(candidate) &&
          !isSmartValuePlaceholder(candidate),
      );

    if (directCandidates.length > 0) {
      return [...new Set(directCandidates)];
    }

    if (typeof obj.key === 'string' && /^[A-Z][A-Z0-9_]+-\d+$/.test(obj.key.trim())) {
      return [obj.key.trim()];
    }

    return [];
  }

  return [];
};

const extractJiraUsersFromCustomFieldValue = (value: unknown): JiraUser[] => {
  if (value === null || value === undefined) return [];

  if (Array.isArray(value)) {
    return value.flatMap(item => extractJiraUsersFromCustomFieldValue(item));
  }

  if (typeof value !== 'object') {
    return [];
  }

  const user = value as JiraUser;
  if (!user.accountId && !user.displayName && !user.emailAddress) {
    return [];
  }

  return [user];
};

const shouldSkipJiraCustomField = (definition?: JiraFieldDefinition): boolean => {
  if (!definition) return false;

  const normalizedName = normalize(definition.name || '');
  const normalizedCustom = normalize(definition.schema?.custom || '');

  return (
    JIRA_CUSTOM_FIELD_NAME_SKIP_PATTERNS.some(pattern => normalizedName.includes(pattern)) ||
    JIRA_CUSTOM_FIELD_CUSTOM_SCHEMA_SKIP_PATTERNS.some(pattern => normalizedCustom.includes(pattern))
  );
};

const TICKET_PRELOAD_QUERY_BATCH_SIZE = 1000;
const EXTERNAL_MAPPING_PRELOAD_QUERY_BATCH_SIZE = 2000;
const FORM_VALUE_PRELOAD_TICKET_BATCH_SIZE = 500;
const FORM_VALUE_PRELOAD_FIELD_BATCH_SIZE = 100;
const ATTACHMENT_ROW_PRELOAD_BATCH_SIZE = 1000;
const ATTACHMENT_IMPORT_CONCURRENCY = 4;
const JIRA_MIGRATION_FALLBACK_EMAIL = 'john.doe@gmail.com';

const chunkArray = <T,>(items: T[], size: number): T[][] => {
  if (size <= 0) return [items];

  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }

  return chunks;
};

const sleep = async (ms: number): Promise<void> => {
  if (!Number.isFinite(ms) || ms <= 0) return;
  await new Promise<void>(resolve => setTimeout(resolve, ms));
};


const mapWithConcurrency = async <T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> => {
  if (items.length === 0) return [];

  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const currentIndex = nextIndex;
        nextIndex += 1;

        if (currentIndex >= items.length) {
          break;
        }

        results[currentIndex] = await worker(items[currentIndex], currentIndex);
      }
    }),
  );

  return results;
};


/** How a sampled value reads for type inference (`summarizeCustomFieldValue`, next to the plaintext). */
type CustomFieldSample = { boolean: boolean; numeric: boolean };

const inferXyneFieldType = (field: JiraFieldDefinition, samples: CustomFieldSample[]): FormFieldType => {
  const schemaType = field.schema?.type;
  const schemaItems = field.schema?.items;

  if (schemaType === 'array' && schemaItems === 'user') return FormFieldType.USER;
  if (schemaType === 'user') return FormFieldType.USER;
  if (schemaType && BOARD_FIELD_TYPE_MAP[schemaType]) return BOARD_FIELD_TYPE_MAP[schemaType] as FormFieldType;
  if (schemaType === 'array') return FormFieldType.MULTI_SELECT;

  if (samples.some(sample => sample.boolean)) return FormFieldType.BOOLEAN;
  if (samples.length > 0 && samples.every(sample => sample.numeric)) return FormFieldType.NUMBER;

  return FormFieldType.STRING;
};

export const mapPriority = (value?: string): TicketPriority => {
  const normalized = (value || '').toLowerCase();
  if (normalized.includes('highest') || normalized.includes('high')) return TicketPriority.HIGH;
  if (normalized.includes('medium')) return TicketPriority.MEDIUM;
  return TicketPriority.LOW;
};

const normalizeNamePart = (value: string): string =>
  value
    .normalize('NFKD')
    .replace(/[^\x00-\x7F]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

const normalizeComparableValue = (value?: string | null): string => normalizeNamePart(value || '');

const isSymmetricTicketReferenceRelation = (relationType: TicketReferenceRelation): boolean =>
  relationType === TicketReferenceRelation.LINKED ||
  relationType === TicketReferenceRelation.DUPLICATE_CONFIRMED ||
  relationType === TicketReferenceRelation.DUPLICATE_POSSIBLE;

const normalizeTicketReferencePair = (
  sourceTicketId: string,
  targetTicketId: string,
  relationType: TicketReferenceRelation,
): { sourceTicketId: string; targetTicketId: string } => {
  if (!isSymmetricTicketReferenceRelation(relationType) || sourceTicketId <= targetTicketId) {
    return { sourceTicketId, targetTicketId };
  }

  return {
    sourceTicketId: targetTicketId,
    targetTicketId: sourceTicketId,
  };
};

const resolveJiraParentIssueKey = (
  issue: JiraIssue,
  fieldDefinitions: JiraFieldDefinition[],
): string | null => {
  const directParentKey = issue.fields.parent?.key;
  if (typeof directParentKey === 'string' && directParentKey.trim()) {
    return directParentKey.trim().toUpperCase();
  }

  const epicLinkFieldIds = fieldDefinitions
    .filter(field => {
      const normalizedName = normalize(field.name || '');
      const normalizedCustom = normalize(field.schema?.custom || '');
      return (
        normalizedName === 'epiclink' ||
        normalizedName === 'epic_link' ||
        normalizedName === 'epiclinkdeprecated' ||
        normalizedCustom.includes('epiclink')
      );
    })
    .map(field => field.id);

  for (const fieldId of epicLinkFieldIds) {
    const rawEpicLink = issue.fields[fieldId];
    if (typeof rawEpicLink === 'string' && rawEpicLink.trim()) {
      return rawEpicLink.trim().toUpperCase();
    }
  }

  return null;
};

export const mapJiraIssueTypeToTicketType = (jiraIssueTypeName?: string): BaseTicketType => {
  const normalized = (jiraIssueTypeName || '').trim().toLowerCase().replace(/[^a-z]/g, '');
  switch (normalized) {
    case 'epic': return BaseTicketType.Epic;
    case 'bug': return BaseTicketType.Fix;
    case 'incident': return BaseTicketType.Fix;
    case 'hotfix': return BaseTicketType.Hotfix;
    case 'story': return BaseTicketType.Story;
    // Jira "Task" doesn't have a direct type in Xyne; treat as Feature by default.
    case 'task': return BaseTicketType.Feature;
    default: return BaseTicketType.Feature;
  }
};

const buildJiraMigrationProjectLogPrefix = (jiraProjectKey: string): string =>
  `[jira-migration][${jiraProjectKey}]`;

const buildJiraMigrationIssueLogPrefix = (jiraProjectKey: string, issue: JiraIssue): string =>
  `${buildJiraMigrationProjectLogPrefix(jiraProjectKey)}[${issue.key || issue.id}]`;

type JiraStageSummary = {
  id: string;
  name: string;
  sequenceNumber: number;
  defaultTicketStatusV2: TicketStatusV2;
};

const parseTicketStatusV2 = (value: string): TicketStatusV2 | null => {
  const normalizedValue = value.trim().toUpperCase();

  switch (normalizedValue) {
    case TicketStatusV2.TODO:
      return TicketStatusV2.TODO;
    case TicketStatusV2.STARTED:
      return TicketStatusV2.STARTED;
    case TicketStatusV2.COMPLETED:
      return TicketStatusV2.COMPLETED;
    case TicketStatusV2.CANCELLED:
      return TicketStatusV2.CANCELLED;
    case TicketStatusV2.PAUSED:
      return TicketStatusV2.PAUSED;
    default:
      return null;
  }
};



export class JiraMigrationImportService {
  ticketRepository = new TicketRepository();
  private jiraClient = new JiraMigrationClient();
  private userResolver = new JiraUserResolver(config.defaultWorkspaceId);
  private userRepository = new UserRepository();
  private externalSourceRepository = new ExternalSourceRepository();
  private cachedTicketsByIssueId = new Map<string, CachedTicketRecord>();
  private cachedTicketsByIssueKey = new Map<string, CachedTicketRecord>();
  private existingExternalMappingsById = new Map<string, {
    entityId: string;
    entityType: ExternalEntityType;
  }>();
  private pendingExternalMappings: Array<{
    externalSourceId: string;
    externalId: string;
    externalThreadId: string;
    entityId: string;
    direction: MessageDirection;
    entityType: ExternalEntityType;
  }> = [];
  private existingFormValuesByKey = new Map<string, string>();
  private existingCommentMessagesByKey = new Map<string, string>();
  private existingAttachmentsByKey = new Map<string, {
    id: string;
    size: number;
    mimetype: string;
    url: string;
    isDeleted?: boolean;
  }>();
  // Set once per execute() run (see resetExecutionCaches/execute); used to stamp workspaceId
  // on rows created from run-scoped buffers (e.g. flushPendingExternalMappings) where threading
  // the value through every call site would be impractical.
  private currentWorkspaceId: string | null = null;

  private async setTicketTagsReplaceSet(ticketId: string, tags: string[], updatedBy: string, workspaceId: string): Promise<void> {
    const desired = Array.from(new Set(tags.map(tag => tag.trim()).filter(tag => tag.length > 0)));

    const existingRows = await db.ticketTag.findMany({
      where: { ticketId },
      select: { name: true },
    });
    const existing = existingRows.map(row => row.name);

    const desiredSet = new Set(desired);
    const existingSet = new Set(existing);

    const toAdd = desired.filter(name => !existingSet.has(name));
    const toRemove = existing.filter(name => !desiredSet.has(name));

    if (toAdd.length > 0) {
      await db.ticketTag.createMany({
        data: toAdd.map(name => ({ ticketId, name, workspaceId })),
        skipDuplicates: true,
      });
      await dualWriteTicketTags(ticketId, toAdd);
    }

    if (toRemove.length > 0) {
      await db.ticketTag.deleteMany({
        where: { ticketId, name: { in: toRemove } },
      });
      // Dual-delete from new table
      await db.ticketTagMapping.deleteMany({
        where: { ticketId, tagName: { in: toRemove } },
      });
    }

    if (toAdd.length > 0 || toRemove.length > 0) {
      await db.ticketActivity.create({
        data: {
          ticketId,
          updatedBy,
          activityType: ActivityType.TAGS,
          value: {
            added: toAdd,
            removed: toRemove,
            source: 'jira-migration',
          },
          workspaceId,
        },
      });
    }
  }

  private queueMessageVespaJobs(messages: Array<{ messageId: string; userId: string }>): void {
    for (const message of messages) {
      queueJiraImportMessageVespaJob(message.messageId, message.userId);
    }
  }

  private queueTicketVespaJob(ticketId: string, userId: string): void {
    queueJiraImportTicketVespaJob(ticketId, userId);
  }

  private queueAttachmentVespaJobs(attachments: Array<{ attachmentId: string; userId: string; mimetype: string; workspaceId?: string }>): void {
    for (const attachment of attachments) {
      queueJiraImportAttachmentVespaJob(attachment.attachmentId, attachment.userId, attachment.mimetype, attachment.workspaceId);
    }
  }

  private resetExecutionCaches(): void {
    this.cachedTicketsByIssueId.clear();
    this.cachedTicketsByIssueKey.clear();
    this.existingExternalMappingsById.clear();
    this.pendingExternalMappings = [];
    this.existingFormValuesByKey.clear();
    this.existingCommentMessagesByKey.clear();
    this.existingAttachmentsByKey.clear();
    this.userResolver.reset();
    this.currentWorkspaceId = null;
  }

  /**
   * Whether `stored` (an encrypted column as stored, read with DEK passthrough) differs from
   * `next`, the value this import would write, as the column stores it. The encryption service
   * compares, next to the plaintext (the importedText template's `unchanged`), so the backend
   * reads neither.
   */
  private async storedTextDiffers(stored: string | UnreadableString | null, next: string, workspaceId: string): Promise<boolean> {
    const result = await composeSafe(
      { template: importedTextTemplate, inputs: { text: UnreadableString.make(next) }, current: typeof stored === 'string' ? UnreadableString.make(stored) : stored },
      { workspaceId },
    );
    return !result.unchanged;
  }

  private cacheTicketRecord(ticket: CachedTicketRecord, issueId?: string | null, issueKey?: string | null): void {
    if (issueId) {
      this.cachedTicketsByIssueId.set(issueId, ticket);
    }

    const resolvedIssueKey = issueKey || ticket.xyneId;
    if (resolvedIssueKey) {
      this.cachedTicketsByIssueKey.set(resolvedIssueKey, ticket);
    }
  }

  private getCachedTicketRecord(issueId: string, issueKey: string): CachedTicketRecord | null {
    return this.cachedTicketsByIssueId.get(issueId) || this.cachedTicketsByIssueKey.get(issueKey) || null;
  }

  private buildFormValueCacheKey(entityId: string, fieldId: string, contextId: string): string {
    return `${entityId}:${fieldId}:${contextId}`;
  }

  private buildCommentMessageCacheKey(conversationId: string, commentId: string): string {
    return `${conversationId}:${commentId}`;
  }

  private buildAttachmentCacheKey(entityId: string, attachmentId: string): string {
    return `${entityId}:${attachmentId}`;
  }

  buildIssueThreadExternalId(issueId: string): string {
    return issueId;
  }

  buildIssueRootMessageExternalId(issueId: string): string {
    return `jira-root:${issueId}`;
  }

  private buildCommentExternalId(commentId: string): string {
    return `jira-comment:${commentId}`;
  }

  private buildTicketAttachmentExternalId(issueId: string, attachmentId: string): string {
    return `jira-ticket-attachment:${issueId}:${attachmentId}`;
  }

  private buildCommentAttachmentExternalId(issueId: string, commentId: string, attachmentId: string): string {
    return `jira-comment-attachment:${issueId}:${commentId}:${attachmentId}`;
  }

  private cacheExternalMapping(externalId: string, entityId: string, entityType: ExternalEntityType): void {
    this.existingExternalMappingsById.set(externalId, { entityId, entityType });
  }

  private getCachedExternalEntityId(externalId: string, entityType: ExternalEntityType): string | null {
    const existingMapping = this.existingExternalMappingsById.get(externalId);
    if (!existingMapping || existingMapping.entityType !== entityType) {
      return null;
    }

    return existingMapping.entityId;
  }

  private async preloadExternalMappings(
    externalSourceId: string,
    externalIds: string[],
    entityType?: ExternalEntityType,
  ): Promise<void> {
    if (externalIds.length === 0) return;

    const externalIdChunks = chunkArray([...new Set(externalIds)], EXTERNAL_MAPPING_PRELOAD_QUERY_BATCH_SIZE);

    for (const externalIdChunk of externalIdChunks) {
      const existingMappings = await db.externalMessage.findMany({
        where: {
          externalSourceId,
          externalId: { in: externalIdChunk },
          ...(entityType ? { entityType } : {}),
        },
        select: {
          externalId: true,
          entityId: true,
          entityType: true,
        },
      });

      for (const mapping of existingMappings) {
        if (!mapping.entityId) continue;
        this.cacheExternalMapping(mapping.externalId, mapping.entityId, mapping.entityType as ExternalEntityType);
      }
    }
  }

  private async findExistingExternalMapping(
    externalSourceId: string,
    externalId: string,
    entityType: ExternalEntityType,
  ): Promise<{ entityId: string; entityType: ExternalEntityType } | null> {
    const cachedEntityId = this.getCachedExternalEntityId(externalId, entityType);
    if (cachedEntityId) {
      return { entityId: cachedEntityId, entityType };
    }

    const existingMapping = await db.externalMessage.findUnique({
      where: {
        externalSourceId_externalId: {
          externalSourceId,
          externalId,
        },
      },
      select: {
        entityId: true,
        entityType: true,
      },
    });

    if (!existingMapping?.entityId || existingMapping.entityType !== entityType) {
      return null;
    }

    this.cacheExternalMapping(externalId, existingMapping.entityId, existingMapping.entityType);

    return {
      entityId: existingMapping.entityId,
      entityType: existingMapping.entityType,
    };
  }

  private queueExternalMapping(mapping: {
    externalSourceId: string;
    externalId: string;
    externalThreadId: string;
    entityId: string;
    direction: MessageDirection;
    entityType: ExternalEntityType;
  }): void {
    const existingEntityId = this.getCachedExternalEntityId(mapping.externalId, mapping.entityType);
    if (existingEntityId) {
      return;
    }

    this.cacheExternalMapping(mapping.externalId, mapping.entityId, mapping.entityType);
    this.pendingExternalMappings.push(mapping);
  }

  private async preloadMappedAttachmentsByExternalIds(
    externalSourceId: string,
    attachmentRefs: Array<{
      externalId: string;
      entityId: string;
      attachmentId: string;
    }>,
  ): Promise<void> {
    if (attachmentRefs.length === 0) return;

    const uniqueAttachmentRefs = Array.from(
      new Map(
        attachmentRefs.map(attachmentRef => [
          `${attachmentRef.externalId}:${attachmentRef.entityId}:${attachmentRef.attachmentId}`,
          attachmentRef,
        ]),
      ).values(),
    );

    await this.preloadExternalMappings(
      externalSourceId,
      uniqueAttachmentRefs.map(attachmentRef => attachmentRef.externalId),
      ExternalEntityType.ATTACHMENT,
    );

    const mappedAttachmentRowIds = [...new Set(
      uniqueAttachmentRefs
        .map(attachmentRef => this.getCachedExternalEntityId(attachmentRef.externalId, ExternalEntityType.ATTACHMENT))
        .filter((attachmentRowId): attachmentRowId is string => Boolean(attachmentRowId)),
    )];

    if (mappedAttachmentRowIds.length === 0) return;

    const attachmentRowsById = new Map<string, { id: string; size: number; mimetype: string; url: string; isDeleted: boolean }>();
    const attachmentRowIdChunks = chunkArray(mappedAttachmentRowIds, ATTACHMENT_ROW_PRELOAD_BATCH_SIZE);

    for (const attachmentRowIdChunk of attachmentRowIdChunks) {
      const attachmentRows = await db.messageAttachment.findMany({
        where: {
          id: { in: attachmentRowIdChunk },
        },
        select: {
          id: true,
          size: true,
          mimetype: true,
          url: true,
          isDeleted: true,
        },
      });

      for (const attachmentRow of attachmentRows) {
        attachmentRowsById.set(attachmentRow.id, attachmentRow);
      }
    }

    for (const attachmentRef of uniqueAttachmentRefs) {
      const mappedAttachmentRowId = this.getCachedExternalEntityId(
        attachmentRef.externalId,
        ExternalEntityType.ATTACHMENT,
      );
      if (!mappedAttachmentRowId) continue;

      const attachmentRow = attachmentRowsById.get(mappedAttachmentRowId);
      if (!attachmentRow) continue;

      this.existingAttachmentsByKey.set(
        this.buildAttachmentCacheKey(attachmentRef.entityId, attachmentRef.attachmentId),
        attachmentRow,
      );
    }
  }

  private async preloadExistingCommentMessages(
    externalSourceId: string,
    conversationId: string,
    commentIds: string[],
  ): Promise<void> {
    if (commentIds.length === 0) return;

    const commentExternalIds = commentIds.map(commentId => this.buildCommentExternalId(commentId));
    await this.preloadExternalMappings(externalSourceId, commentExternalIds, ExternalEntityType.MESSAGE);

    for (const commentId of commentIds) {
      const existingMessageId = this.getCachedExternalEntityId(
        this.buildCommentExternalId(commentId),
        ExternalEntityType.MESSAGE,
      );
      if (!existingMessageId) continue;

      this.existingCommentMessagesByKey.set(
        this.buildCommentMessageCacheKey(conversationId, commentId),
        existingMessageId,
      );
    }
  }


  private async preloadTicketRecordsByIssueRefs(
    externalSourceId: string,
    issueRefs: Array<{ issueId: string; issueKey: string }>,
  ): Promise<void> {
    if (issueRefs.length === 0) return;

    const normalizedIssueRefs = issueRefs.filter(
      issueRef => Boolean(issueRef.issueId) && Boolean(issueRef.issueKey),
    );
    if (normalizedIssueRefs.length === 0) return;

    const uniqueIssueIds = [...new Set(normalizedIssueRefs.map(issueRef => issueRef.issueId))];
    const existingTicketsById = new Map<string, any>();

    await this.preloadExternalMappings(externalSourceId, uniqueIssueIds, ExternalEntityType.TICKET);

    const mappedTicketIds = [...new Set(
      uniqueIssueIds
        .map(issueId => this.getCachedExternalEntityId(issueId, ExternalEntityType.TICKET))
        .filter((ticketId): ticketId is string => Boolean(ticketId)),
    )];

    if (mappedTicketIds.length > 0) {
      const ticketIdChunks = chunkArray(mappedTicketIds, TICKET_PRELOAD_QUERY_BATCH_SIZE);

      for (const ticketIdChunk of ticketIdChunks) {
        // description as stored (DEK passthrough): the cache only carries it to a sub-ticket copy.
        const mappedTickets = await runWithDekPassthrough(async () => await db.ticket.findMany({
          where: {
            id: { in: ticketIdChunk },
          },
          select: {
            id: true,
            conversationId: true,
            xyneId: true,
            title: true,
            description: true,
            createdBy: true,
            assignedTo: true,
            workspaceId: true,
          },
        }));

        for (const ticket of mappedTickets) {
          existingTicketsById.set(ticket.id, ticket);
        }
      }
    }

    for (const issueRef of normalizedIssueRefs) {
      if (this.getCachedTicketRecord(issueRef.issueId, issueRef.issueKey)) {
        continue;
      }

      const mappedTicketId = this.getCachedExternalEntityId(issueRef.issueId, ExternalEntityType.TICKET);
      const mappedTicket = mappedTicketId ? existingTicketsById.get(mappedTicketId) : null;
      if (!mappedTicket) {
        continue;
      }

      const cachedTicket: CachedTicketRecord = {
        id: mappedTicket.id,
        conversationId: mappedTicket.conversationId,
        xyneId: mappedTicket.xyneId,
        title: mappedTicket.title,
        description: mappedTicket.description,
        createdBy: mappedTicket.createdBy,
        assignedTo: mappedTicket.assignedTo,
        workspaceId: mappedTicket.workspaceId,
      };

      this.cacheTicketRecord(cachedTicket, issueRef.issueId, issueRef.issueKey);
    }
  }

  private async preloadExistingTickets(externalSourceId: string, issues: JiraIssue[]): Promise<void> {
    await this.preloadTicketRecordsByIssueRefs(
      externalSourceId,
      issues.map(issue => ({ issueId: issue.id, issueKey: issue.key })),
    );
  }

  private async preloadExistingExternalMappings(externalSourceId: string, issues: JiraIssue[]): Promise<void> {
    if (issues.length === 0) return;

    const issueIds = [...new Set(issues.map(issue => issue.id).filter(Boolean))];
    if (issueIds.length === 0) return;

    const issueIdChunks = chunkArray(issueIds, EXTERNAL_MAPPING_PRELOAD_QUERY_BATCH_SIZE);

    for (const issueIdChunk of issueIdChunks) {
      const existingMappings = await db.externalMessage.findMany({
        where: {
          externalSourceId,
          externalId: { in: issueIdChunk },
          entityType: ExternalEntityType.TICKET,
        },
        select: {
          externalId: true,
          entityId: true,
          entityType: true,
        },
      });

      for (const mapping of existingMappings) {
        if (!mapping.entityId) continue;
        this.cacheExternalMapping(mapping.externalId, mapping.entityId, mapping.entityType as ExternalEntityType);
      }
    }
  }

  private async preloadExistingFormValues(ticketIds: string[], fieldIds: string[], contextId: string): Promise<void> {
    if (ticketIds.length === 0 || fieldIds.length === 0) return;

    const ticketIdChunks = chunkArray(ticketIds, FORM_VALUE_PRELOAD_TICKET_BATCH_SIZE);
    const fieldIdChunks = chunkArray(fieldIds, FORM_VALUE_PRELOAD_FIELD_BATCH_SIZE);

    for (const ticketIdChunk of ticketIdChunks) {
      for (const fieldIdChunk of fieldIdChunks) {
        const existingValues = await findFormEntityValueKeys(db, {
          where: {
            entityType: FormEntityType.TICKET,
            contextId,
            entityId: { in: ticketIdChunk },
            fieldId: { in: fieldIdChunk },
          },
        });

        for (const value of existingValues) {
          if (!value.contextId) continue;

          this.existingFormValuesByKey.set(
            this.buildFormValueCacheKey(value.entityId, value.fieldId, value.contextId),
            value.id,
          );
        }
      }
    }
  }

  private async ensureBoardCustomFieldsIncremental(
    boardId: string,
    boardName: string,
    actorUserId: string,
    workspaceId: string,
    fieldDefinitions: JiraFieldDefinition[],
    issues: JiraIssue[],
    existingFieldMap: Map<string, { fieldId: string; fieldType: string }>,
    skippedCustomFieldIds: Set<string>,
  ): Promise<{
    formId: string | null;
    createdCount: number;
    reusedCount: number;
    fieldMap: Map<string, { fieldId: string; fieldType: string }>;
  }> {
    // A readable field's samples are told apart by their values; a text field's can't be read,
    // so each one counts.
    const customFieldStats = new Map<string, { samples: CustomFieldSample[]; seen: Set<string>; issueCoverageCount: number }>();
    const fieldDefinitionMap = new Map(fieldDefinitions.map(field => [field.id, field]));

    for (const issue of issues) {
      for (const [fieldId, field] of Object.entries(issue.customFields)) {
        if (existingFieldMap.has(fieldId)) continue;
        if (skippedCustomFieldIds.has(fieldId)) continue;
        if (shouldSkipJiraCustomField(fieldDefinitionMap.get(fieldId))) continue;
        if (!field.summary.present || field.summary.importEmpty) continue;

        const stat = customFieldStats.get(fieldId) || { samples: [], seen: new Set<string>(), issueCoverageCount: 0 };
        stat.issueCoverageCount += 1;
        const sampleKey = field.kind === 'text' ? null : (field.meaningful ?? []).join(', ');
        if (sampleKey === null || !stat.seen.has(sampleKey)) {
          if (sampleKey !== null) stat.seen.add(sampleKey);
          stat.samples.push({ boolean: field.summary.importBoolean, numeric: field.summary.importNumeric });
        }
        customFieldStats.set(fieldId, stat);
      }
    }

    if (customFieldStats.size === 0) {
      return { formId: null, createdCount: 0, reusedCount: 0, fieldMap: new Map() };
    }

    const formId = await this.ensureBoardForm(boardId, boardName, actorUserId, workspaceId);
    const existingFields = await resolveFormFieldDefinitionsForForm(db, formId);

    const fieldMap = new Map<string, { fieldId: string; fieldType: string }>();
    let createdCount = 0;
    let reusedCount = 0;
    const existingFieldsByNormalizedName = new Map(
      existingFields.map(field => [normalize(field.fieldName), field]),
    );
    const fieldsToCreate: Array<{
      jiraFieldId: string;
      normalizedFieldName: string;
      fieldName: string;
      fieldType: FormFieldType;
    }> = [];

    for (const [fieldId, stats] of customFieldStats.entries()) {
      if (skippedCustomFieldIds.has(fieldId)) {
        continue;
      }

      const definition = fieldDefinitionMap.get(fieldId);
      const jiraFieldName = definition?.name || fieldId;
      const suggestedXyneFieldName = sanitizeFieldName(jiraFieldName);
      const suggestedXyneFieldType = inferXyneFieldType(
        definition || { id: fieldId, name: jiraFieldName },
        stats.samples.slice(0, 50),
      ) as FormFieldType;

      const isComplexUnsupported =
        definition?.schema?.custom?.includes('cascadingselect') ||
        definition?.schema?.custom?.includes('grouppicker') ||
        definition?.schema?.custom?.includes('version') ||
        definition?.schema?.custom?.includes('project');

      if (isComplexUnsupported) {
        continue;
      }

      const normalizedFieldName = normalize(suggestedXyneFieldName);
      const existing = existingFieldsByNormalizedName.get(normalizedFieldName);
      if (existing) {
        reusedCount += 1;
        fieldMap.set(fieldId, { fieldId: existing.id, fieldType: existing.fieldType });
        continue;
      }

      fieldsToCreate.push({
        jiraFieldId: fieldId,
        normalizedFieldName,
        fieldName: suggestedXyneFieldName,
        fieldType: suggestedXyneFieldType,
      });
    }

    if (fieldsToCreate.length > 0) {
      let currentMaxFieldSequence = existingFields.reduce(
        (max, field) => Math.max(max, field.sequenceNumber),
        0,
      );
      const formFieldsToCreate = [];
      for (const field of fieldsToCreate) {
        const sequenceNumber = await EntitySequenceService.getNextFormFieldSequence(
          formId,
          currentMaxFieldSequence,
        );
        currentMaxFieldSequence = Math.max(currentMaxFieldSequence, sequenceNumber);
        formFieldsToCreate.push({
          formId,
          fieldName: field.fieldName,
          fieldType: field.fieldType,
          isOptional: true,
          sequenceNumber,
          workspaceId,
        });
      }

      await db.formFields.createMany({
        data: formFieldsToCreate,
        skipDuplicates: true,
      });

      const refreshedFields = await resolveFormFieldDefinitionsForForm(db, formId);

      for (const field of refreshedFields) {
        existingFieldsByNormalizedName.set(normalize(field.fieldName), field);
      }

      createdCount += fieldsToCreate.length;
    }

    for (const field of fieldsToCreate) {
      const created = existingFieldsByNormalizedName.get(field.normalizedFieldName);
      if (!created) {
        continue;
      }

      fieldMap.set(field.jiraFieldId, { fieldId: created.id, fieldType: created.fieldType });
    }

    return {
      formId,
      createdCount,
      reusedCount,
      fieldMap,
    };
  }

  private buildIssueRelationshipSnapshot(issue: JiraIssue, parentFieldIds: string[]): JiraIssue {
    const fields: Record<string, any> = {
      parent: issue.fields.parent,
      issuelinks: issue.fields.issuelinks,
    };

    for (const fieldId of parentFieldIds) {
      if (fieldId in issue.fields) {
        fields[fieldId] = issue.fields[fieldId];
      }
    }

    return { ...issue, fields };
  }

  private async ensureExactJiraStages(
    boardId: string,
    actorUserId: string,
    workspaceId: string,
    issues: JiraIssue[],
    stages: JiraStageSummary[],
    statusV2ByStatus: Map<string, TicketStatusV2>,
    jiraStatusOrder?: string[],
    excludedStageNames?: string[],
  ): Promise<JiraStageSummary[]> {
    const stageByNormalizedName = new Map(
      stages.map(stage => [normalize(stage.name), stage] as const),
    );

    let currentMaxStageSequence = stages.reduce(
      (maxValue, stage) => Math.max(maxValue, stage.sequenceNumber),
      0,
    );

    for (const issue of issues) {
      const statusName = issue.fields.status?.name?.trim();
      if (!statusName) continue;

      const normalizedStatusName = normalize(statusName);
      if (!normalizedStatusName) continue;

      const mappedStatusV2 = statusV2ByStatus.get(normalizedStatusName);
      if (!mappedStatusV2) {
        throw new Error(
          `Missing StatusV2 mapping for Jira status '${statusName}'. Add mappings for all statuses before migrating.`,
        );
      }

      const existingStage = stageByNormalizedName.get(normalizedStatusName);

      if (!existingStage) {
        const sequenceNumber = await EntitySequenceService.getNextBoardStageSequence(
          boardId,
          currentMaxStageSequence,
        );
        currentMaxStageSequence = Math.max(currentMaxStageSequence, sequenceNumber);
        const createdStage = await db.stage.create({
          data: {
            name: statusName,
            boardId,
            sequenceNumber,
            createdBy: actorUserId,
            defaultTicketStatusV2: mappedStatusV2,
            workspaceId,
          },
        });

        const createdStageSummary: JiraStageSummary = {
          id: createdStage.id,
          name: createdStage.name,
          sequenceNumber: createdStage.sequenceNumber,
          defaultTicketStatusV2: createdStage.defaultTicketStatusV2 as TicketStatusV2,
        };

        stages.push(createdStageSummary);
        stageByNormalizedName.set(normalizedStatusName, createdStageSummary);
        continue;
      }

      if (existingStage.defaultTicketStatusV2 !== mappedStatusV2) {
        const updatedStage = await db.stage.update({
          where: { id: existingStage.id },
          data: { defaultTicketStatusV2: mappedStatusV2 },
          select: {
            id: true,
            name: true,
            sequenceNumber: true,
            defaultTicketStatusV2: true,
          },
        });

        const stageIndex = stages.findIndex(stage => stage.id === updatedStage.id);
        if (stageIndex !== -1) {
          stages[stageIndex] = updatedStage as JiraStageSummary;
        }
        stageByNormalizedName.set(normalizedStatusName, updatedStage as JiraStageSummary);
      }
    }

    if (jiraStatusOrder && jiraStatusOrder.length > 0) {
      const excludedNormalized = new Set((excludedStageNames || []).map(name => normalize(name || '')).filter(Boolean));
      const desiredStages: JiraStageSummary[] = [];
      const stageById = new Map(stages.map(stage => [stage.id, stage] as const));

      for (const normalizedStatusName of jiraStatusOrder) {
        const stage = stageByNormalizedName.get(normalizedStatusName);
        if (stage && !excludedNormalized.has(normalize(stage.name))) {
          desiredStages.push(stage);
          stageById.delete(stage.id);
        }
      }

      const remainder = [...stageById.values()].sort((left, right) => left.sequenceNumber - right.sequenceNumber);
      desiredStages.push(...remainder);

      const orderChanged =
        desiredStages.length === stages.length &&
        desiredStages.some((stage, index) => stages[index]?.id !== stage.id);

      if (orderChanged) {
        // Preserve the allocated sequence set (and any deletion gaps) while
        // moving those values across stages to match the requested order.
        const stageSequencePool = stages
          .map(stage => stage.sequenceNumber)
          .sort((left, right) => left - right);
        const resequenced = await db.$transaction(
          desiredStages.map((stage, index) =>
            db.stage.update({
              where: { id: stage.id },
              data: { sequenceNumber: stageSequencePool[index]! },
              select: {
                id: true,
                name: true,
                sequenceNumber: true,
                defaultTicketStatusV2: true,
              },
            }),
          ),
        );
        stages = resequenced as JiraStageSummary[];
      }
    }

    stages.sort((left, right) => left.sequenceNumber - right.sequenceNumber);

    return stages;
  }

  private async ensureBoardForm(boardId: string, boardName: string, actorUserId: string, workspaceId: string) {
    const existingMapping = await db.formContextMapping.findFirst({
      where: {
        contextId: boardId,
        contextType: FormContextType.BOARD,
        entityType: FormEntityType.TICKET,
      },
    });

    if (existingMapping) {
      return existingMapping.formId;
    }

    const form = await db.form.create({
      data: {
        formName: `${boardName} Imported Jira Fields`,
        formDescription: `Imported Jira custom fields for ${boardName}`,
        contextType: FormContextType.BOARD,
        entityType: FormEntityType.TICKET,
        workspaceId: workspaceId,
        createdBy: actorUserId,
      },
    });

    await db.formContextMapping.create({
      data: {
        formId: form.id,
        contextId: boardId,
        contextType: FormContextType.BOARD,
        entityType: FormEntityType.TICKET,
        workspaceId,
      },
    });

    return form.id;
  }


  private async normalizeFormValue(
    rawValue: any,
    fieldType: string,
    fallbackUserId: string,
    unresolvedUsers: Map<string, UnresolvedJiraUser>,
    issueKey: string,
  ): Promise<any> {
    if (rawValue === null || rawValue === undefined) return null;

    if (fieldType === 'USER') {
      const jiraUsers = extractJiraUsersFromCustomFieldValue(rawValue);
      if (jiraUsers.length === 0) {
        return null;
      }

      const resolvedUserIds = [
        ...new Set(
          (await Promise.all(
            jiraUsers.map(user => this.userResolver.resolveUser(user, fallbackUserId, unresolvedUsers, issueKey)),
          )).filter(Boolean),
        ),
      ];

      return resolvedUserIds.length > 0 ? resolvedUserIds : null;
    }

    const meaningfulValues = extractMeaningfulJiraCustomFieldValues(rawValue);
    if (meaningfulValues.length === 0) {
      return null;
    }

    if (fieldType === 'MULTI_SELECT') {
      return meaningfulValues;
    }

    return meaningfulValues.join(', ');
  }

  /**
   * What an issue's custom field stores in its board field: a readable field's value as before;
   * a text field's as stored (`StoredFormText`) for a STRING field, or its readable number or
   * boolean for a NUMBER / BOOLEAN one. A text field can't fill any other type without being
   * read, so it is left out. Null when there is nothing to store.
   */
  private async formValueFor(
    issue: JiraIssue,
    jiraFieldId: string,
    fieldType: string,
    fallbackUserId: string,
    unresolvedUsers: Map<string, UnresolvedJiraUser>,
  ): Promise<{ value: unknown; text?: StoredFormText } | null> {
    const field = issue.customFields[jiraFieldId];
    if (field?.kind === 'text') {
      if (fieldType === FormFieldType.STRING) {
        const textValue = issue.values[jiraIssueValue.customField(jiraFieldId)];
        return textValue ? { value: null, text: { textValue, textHash: field.textHash ?? null } } : null;
      }
      if (fieldType === FormFieldType.NUMBER || fieldType === FormFieldType.BOOLEAN) {
        return field.scalar ? { value: field.scalar } : null;
      }
      return null;
    }
    const value = await this.normalizeFormValue(issue.fields[jiraFieldId], fieldType, fallbackUserId, unresolvedUsers, issue.key);
    if (
      value === null ||
      value === undefined ||
      (typeof value === 'string' && value.trim() === '') ||
      (Array.isArray(value) && value.length === 0)
    ) {
      return null;
    }
    return { value };
  }

  /** An issue's attachment names by id, as its values hold them. */
  private attachmentFilenames(issue: JiraIssue): Record<string, string> {
    const names: Record<string, string> = {};
    for (const attachment of (issue.fields.attachment as JiraAttachment[] | undefined) ?? []) {
      const name = issue.values[jiraIssueValue.attachmentFilename(attachment.id)];
      if (name) names[attachment.id] = name;
    }
    return names;
  }

  /** An attachment's file name as `message_attachments.originalFilename` stores it; its id when Jira gave none. */
  private attachmentFilename(issue: JiraIssue, attachment: JiraAttachment): string {
    return issue.values[jiraIssueValue.attachmentFilename(attachment.id)] ?? attachment.id;
  }

  private async findExistingTicketByJiraId(externalSourceId: string, issueId: string, issueKey: string) {
    const cachedTicket = this.getCachedTicketRecord(issueId, issueKey);
    if (cachedTicket) {
      return cachedTicket;
    }

    const existingTicketMapping = await this.findExistingExternalMapping(
      externalSourceId,
      issueId,
      ExternalEntityType.TICKET,
    );

    if (existingTicketMapping?.entityId) {
      // description as stored (DEK passthrough): the cache only carries it to a sub-ticket copy.
      const existingTicketId = existingTicketMapping.entityId;
      const existingTicket = await runWithDekPassthrough(async () => await db.ticket.findUnique({
        where: { id: existingTicketId },
        select: {
          id: true,
          conversationId: true,
          xyneId: true,
          title: true,
          description: true,
          createdBy: true,
          assignedTo: true,
          workspaceId: true,
        },
      }));

      if (existingTicket) {
        const cachedRecord: CachedTicketRecord = {
          id: existingTicket.id,
          conversationId: existingTicket.conversationId,
          xyneId: existingTicket.xyneId,
          title: existingTicket.title,
          description: existingTicket.description,
          createdBy: existingTicket.createdBy,
          assignedTo: existingTicket.assignedTo,
          workspaceId: existingTicket.workspaceId,
        };
        this.cacheTicketRecord(cachedRecord, issueId, issueKey);
        return cachedRecord;
      }
    }

    return null;
  }

  private async findExistingAttachment(entityId: string, attachmentId: string) {
    const cacheKey = this.buildAttachmentCacheKey(entityId, attachmentId);
    return this.existingAttachmentsByKey.get(cacheKey) || null;
  }

  private parseJiraAttachmentIdFromExternalId(externalId: string): string | null {
    const parts = (externalId || '').split(':');
    const attachmentId = parts[parts.length - 1] || '';
    return attachmentId.trim() ? attachmentId.trim() : null;
  }

  private async syncDeletedTicketAttachments(
    externalSourceId: string,
    issueId: string,
    jiraAttachmentIds: Set<string>,
  ): Promise<void> {
    const prefix = `jira-ticket-attachment:${issueId}:`;
    const existingMappings = await db.externalMessage.findMany({
      where: {
        externalSourceId,
        entityType: ExternalEntityType.ATTACHMENT,
        externalId: { startsWith: prefix },
      },
      select: {
        externalId: true,
        entityId: true,
      },
    });

    const attachmentRowIdsToDelete: string[] = [];
    const attachmentRowIdsToUndelete: string[] = [];

    for (const mapping of existingMappings) {
      const attachmentId = this.parseJiraAttachmentIdFromExternalId(mapping.externalId);
      if (!attachmentId) continue;
      if (!mapping.entityId) continue;

      if (jiraAttachmentIds.has(attachmentId)) {
        attachmentRowIdsToUndelete.push(mapping.entityId);
      } else {
        attachmentRowIdsToDelete.push(mapping.entityId);
      }
    }

    if (attachmentRowIdsToUndelete.length > 0) {
      await db.messageAttachment.updateMany({
        where: { id: { in: attachmentRowIdsToUndelete }, isDeleted: true },
        data: { isDeleted: false },
      });
    }

    if (attachmentRowIdsToDelete.length > 0) {
      await db.messageAttachment.updateMany({
        where: { id: { in: attachmentRowIdsToDelete }, isDeleted: false },
        data: { isDeleted: true },
      });
    }
  }

  private async syncDeletedCommentAttachments(
    externalSourceId: string,
    issueId: string,
    desiredExternalIds: Set<string>,
  ): Promise<void> {
    const prefix = `jira-comment-attachment:${issueId}:`;
    const existingMappings = await db.externalMessage.findMany({
      where: {
        externalSourceId,
        entityType: ExternalEntityType.ATTACHMENT,
        externalId: { startsWith: prefix },
      },
      select: {
        externalId: true,
        entityId: true,
      },
    });

    const attachmentRowIdsToDelete: string[] = [];
    const attachmentRowIdsToUndelete: string[] = [];

    for (const mapping of existingMappings) {
      if (!mapping.entityId) continue;
      if (desiredExternalIds.has(mapping.externalId)) {
        attachmentRowIdsToUndelete.push(mapping.entityId);
      } else {
        attachmentRowIdsToDelete.push(mapping.entityId);
      }
    }

    if (attachmentRowIdsToUndelete.length > 0) {
      await db.messageAttachment.updateMany({
        where: { id: { in: attachmentRowIdsToUndelete }, isDeleted: true },
        data: { isDeleted: false },
      });
    }

    if (attachmentRowIdsToDelete.length > 0) {
      await db.messageAttachment.updateMany({
        where: { id: { in: attachmentRowIdsToDelete }, isDeleted: false },
        data: { isDeleted: true },
      });
    }
  }

  /**
   * A Jira description or comment as the HTML a message stores (`jiraRichText`): its mentions
   * (facts) resolved to users here, the rendering done by the encryption service next to the
   * text (the `jiraRichText` ingest parser). With `current` (the message as stored), the parser
   * reports `changed: false` when it still holds this.
   */
  private async renderJiraMessageContent(
    text: { adf: string | undefined; mentions: AdfMention[] },
    unresolvedUsers: Map<string, UnresolvedJiraUser>,
    fallbackHtml: string,
    issueKey: string,
    workspaceId: string,
    current?: UnreadableString | null,
  ): Promise<ComposeResult> {
    const mentions: Record<string, { userId: string; username: string }> = {};
    for (const mention of text.mentions) {
      const key = adfMentionKey(mention);
      if (!key || key in mentions) continue;
      const userId = await this.userResolver.resolveUserOrNull(
        { accountId: mention.id, displayName: mention.displayName || mention.text },
        unresolvedUsers,
        issueKey,
      );
      const username = (mention.displayName || mention.text || '').replace(/^@/, '').trim();
      if (userId && username) mentions[key] = { userId, username };
    }
    const [result] = await ingestHeld(
      workspaceId,
      'jiraRichText',
      { adf: text.adf ?? null, current: current ?? null },
      { mentions, fallbackHtml },
    );
    return result!.facts.changed === false ? { unchanged: true } : { unchanged: false, value: UnreadableString.make(result!.values.content!) };
  }

  /** A rendered value as it is written: the composed value as its column stores it. */
  private storedMessageContent(result: ComposeResult): UnreadableString {
    if (result.unchanged) throw new Error('A new message has no stored content to keep');
    return result.value;
  }

  private async syncConversationDerivedMd(conversationId: string, ticketId: string): Promise<void> {
    // Everything is read as stored (DEK passthrough). ticket_md is built from the ticket as stored,
    // its description as ciphertext, as the Zero ticket handler builds it; initial_message_md is
    // rebuilt by the encryption service (initialMessageMd template), which alone reads the text.
    // Awaited inside the scope: a Prisma query runs when awaited.
    const [ticket, conversation] = await runWithDekPassthrough(async () => await Promise.all([
      db.ticket.findUnique({ where: { id: ticketId } }),
      db.conversation.findUnique({
        where: { conversationId },
        select: { initialMessageId: true, initial_message_md: true, workspaceId: true },
      }),
    ]));

    if (!ticket || !conversation?.initialMessageId) return;

    const initialMessage = await runWithDekPassthrough(async () => await db.message.findUnique({
      where: { messageId: conversation.initialMessageId! },
    }));

    await runWithDekPassthrough(async () => await syncConversationTicketMdFromPrismaTicket(db as any, ticket));
    if (initialMessage) {
      const result = await this.renderInitialMessageMd(initialMessage, conversation.workspaceId, conversation.initial_message_md);
      if (!result.unchanged) {
        await runWithDekPassthrough(async () => await db.conversation.update({
          where: { conversationId },
          data: { initial_message_md: result.value },
          select: { conversationId: true },
        }));
      }
    }
  }

  /**
   * A conversation's `initial_message_md` from its root message as stored (`content` and
   * `link_preview_md` as ciphertext where encrypted), built by the encryption service. With
   * `current` (the column as stored), `unchanged` says it already holds this.
   */
  private renderInitialMessageMd(
    message: Omit<ComposeInputs<typeof initialMessageMdTemplate>, 'createdAt'> & { createdAt: Date },
    workspaceId: string,
    current?: UnreadableString | null,
  ): Promise<ComposeResult> {
    return composeSafe(
      {
        template: initialMessageMdTemplate,
        inputs: {
          messageId: message.messageId,
          conversationId: message.conversationId,
          workspaceId: message.workspaceId,
          senderId: message.senderId,
          msgType: message.msgType,
          hasAttachment: message.hasAttachment,
          edited: message.edited,
          isDeleted: message.isDeleted,
          showInChannel: message.showInChannel,
          visibleTo: message.visibleTo,
          metadata: message.metadata,
          nudgeCount: message.nudgeCount,
          isSent: message.isSent,
          reactions_md: message.reactions_md,
          childConversationId: message.childConversationId,
          content: message.content,
          createdAt: message.createdAt.getTime(),
          link_preview_md: message.link_preview_md,
        },
        current,
      },
      { workspaceId },
    );
  }

  /** The `initial_message_md` of a new ticket's root message, as written by `processIssuesChunkTx`. */
  private async composeInitialMessageMd(message: {
    messageId: string;
    conversationId: string;
    workspaceId: string;
    senderId: string;
    content: UnreadableString;
    createdAt: Date;
  }): Promise<UnreadableString> {
    const result = await this.renderInitialMessageMd(
      {
        ...message,
        msgType: MessageType.USER,
        hasAttachment: false,
        edited: false,
        isDeleted: false,
        showInChannel: false,
        visibleTo: null,
        metadata: null,
        nudgeCount: 0,
        isSent: true,
        reactions_md: null,
        link_preview_md: null,
        childConversationId: null,
      },
      message.workspaceId,
    );
    if (result.unchanged) throw new Error('A new conversation has no stored initial message to keep');
    return result.value;
  }

  private async importComments(
    externalSourceId: string,
    issue: JiraIssue,
    conversationId: string,
    channelId: string,
    fallbackUserId: string,
    unresolvedUsers: Map<string, UnresolvedJiraUser>,
    workspaceId: string,
  ): Promise<{
    imported: number;
    skipped: number;
    lastCommentAt?: Date;
    commentMessageMap: Map<string, string>;
    comments: JiraComment[];
  }> {
    const comments = await this.jiraClient.fetchAllComments(issue.key, { workspaceId, attachmentFilenames: this.attachmentFilenames(issue) });
    await this.preloadExistingCommentMessages(
      externalSourceId,
      conversationId,
      comments.map(comment => comment.id),
    );
    let imported = 0;
    let skipped = 0;
    let lastCommentAt: Date | undefined;
    const commentMessageMap = new Map<string, string>();
    const participantJoinedAtByUserId = new Map<string, Date>();
    const messagesToCreate: Array<{
      messageId: string;
      externalId: string;
      conversationId: string;
      senderId: string;
      workspaceId: string;
      content: UnreadableString;
      msgType: MessageType;
      hasAttachment: boolean;
      edited: boolean;
      isDeleted: boolean;
      showInChannel: boolean;
      visibleTo: null;
      createdAt: Date;
    }> = [];

	    for (const comment of comments) {
	      const cacheKey = this.buildCommentMessageCacheKey(conversationId, comment.id);
	      const existingMessageId = this.existingCommentMessagesByKey.get(cacheKey);
	      if (existingMessageId) {
	        skipped += 1;
	        commentMessageMap.set(comment.id, existingMessageId);

	        // Jira comments can be edited. If the comment exists, refresh content when it differs.
	        // The content is read as stored (DEK passthrough) and compared by the encryption service.
	        try {
	          const existingMessage = await runWithDekPassthrough(async () => await db.message.findUnique({
	            where: { messageId: existingMessageId },
	            select: { messageId: true, content: true, senderId: true, edited: true, workspaceId: true },
	          }));

	          if (existingMessage) {
	            const nextSenderId = await this.userResolver.resolveUser(
	              comment.author,
	              fallbackUserId,
	              unresolvedUsers,
	              issue.key,
	            );
	            const nextContent = await this.renderJiraMessageContent(
	              { adf: comment.values[jiraCommentValue.bodyAdf], mentions: comment.mentions },
	              unresolvedUsers,
	              '<p>[Imported Jira comment]</p>',
	              issue.key,
	              existingMessage.workspaceId,
	              existingMessage.content,
	            );

	            if (existingMessage.senderId !== nextSenderId || !nextContent.unchanged) {
	              await db.message.update({
	                where: { messageId: existingMessageId },
	                data: {
	                  ...(nextContent.unchanged ? {} : { content: this.storedMessageContent(nextContent) }),
	                  senderId: nextSenderId,
	                  edited: true,
	                },
	              });

	              this.queueMessageVespaJobs([
	                { messageId: existingMessageId, userId: nextSenderId },
	              ]);
	            }
	          }
	        } catch (error) {
	          logger.warn('[JiraMigration] Failed to sync edited Jira comment', {
	            issueKey: issue.key,
	            commentId: comment.id,
	            error: error instanceof Error ? error.message : String(error),
	          });
	        }

	        this.queueExternalMapping({
	          externalSourceId,
	          externalId: this.buildCommentExternalId(comment.id),
	          externalThreadId: this.buildIssueThreadExternalId(issue.id),
	          entityId: existingMessageId,
          direction: MessageDirection.INCOMING,
          entityType: ExternalEntityType.MESSAGE,
        });
        continue;
      }

      const senderId = await this.userResolver.resolveUser(comment.author, fallbackUserId, unresolvedUsers, issue.key);
      const createdAt = comment.created ? new Date(comment.created) : new Date();
      const content = this.storedMessageContent(
        await this.renderJiraMessageContent(
          { adf: comment.values[jiraCommentValue.bodyAdf], mentions: comment.mentions },
          unresolvedUsers,
          '<p>[Imported Jira comment]</p>',
          issue.key,
          workspaceId,
        ),
      );
      const messageId = randomUUID();

      messagesToCreate.push({
        messageId,
        externalId: this.buildCommentExternalId(comment.id),
        conversationId,
        senderId,
        workspaceId,
        content,
        msgType: MessageType.USER,
        hasAttachment: false,
        edited: false,
        isDeleted: false,
        showInChannel: false,
        visibleTo: null,
        createdAt,
      });
      commentMessageMap.set(comment.id, messageId);
      this.existingCommentMessagesByKey.set(cacheKey, messageId);

      const existingJoinedAt = participantJoinedAtByUserId.get(senderId);
      if (!existingJoinedAt || createdAt < existingJoinedAt) {
        participantJoinedAtByUserId.set(senderId, createdAt);
      }

      imported += 1;
      if (!lastCommentAt || createdAt > lastCommentAt) {
        lastCommentAt = createdAt;
      }
    }

    if (messagesToCreate.length > 0) {
      await db.message.createMany({
        data: messagesToCreate.map(({ externalId, ...message }) => message) as any,
      });
      messagesToCreate.forEach(message => {
        this.queueExternalMapping({
          externalSourceId,
          externalId: message.externalId,
          externalThreadId: this.buildIssueThreadExternalId(issue.id),
          entityId: message.messageId,
          direction: MessageDirection.INCOMING,
          entityType: ExternalEntityType.MESSAGE,
        });
      });
      this.queueMessageVespaJobs(
        messagesToCreate.map(message => ({
          messageId: message.messageId,
          userId: message.senderId,
        })),
      );
    }

    if (participantJoinedAtByUserId.size > 0) {
      await db.conversationParticipant.createMany({
        data: Array.from(participantJoinedAtByUserId.entries()).map(([userId, joinedAt]) => ({
          id: randomUUID(),
          conversationId,
          userId,
          participationType: ConversationParticipation.AUTHOR,
          isSubscribed: true,
          joinedAt,
          channelId,
          workspaceId,
        })),
        skipDuplicates: true,
      });

      await db.conversationParticipant.updateMany({
        where: {
          conversationId,
          userId: { in: Array.from(participantJoinedAtByUserId.keys()) },
        },
        data: {
          participationType: ConversationParticipation.AUTHOR,
          isSubscribed: true,
        },
      });
    }

    if (comments.length > 0) {
      await db.conversation.update({
        where: { conversationId },
        data: {
          replyCount: comments.length,
          ...(lastCommentAt && { lastActivityAt: lastCommentAt }),
        },
      });

      if (lastCommentAt) {
        await db.conversationParticipant.updateMany({
          where: {
            conversationId,
            OR: [{ lastReplyAt: null }, { lastReplyAt: { lt: lastCommentAt } }],
          },
          data: { lastReplyAt: lastCommentAt },
        });

        await db.conversationParticipant.updateMany({
          where: {
            conversationId,
            OR: [{ lastReadAt: null }, { lastReadAt: { lt: lastCommentAt } }],
          },
          data: { lastReadAt: lastCommentAt },
        });
      }
    }

    return { imported, skipped, lastCommentAt, commentMessageMap, comments };
  }

  private scoreCommentAttachmentCandidate(
    comment: JiraComment,
    mediaRef: JiraCommentMediaRef,
    attachment: JiraAttachment,
    remainingAttachmentCount: number,
    totalMediaRefCount: number,
  ): number {
    let score = 0;

    const normalizedCommentAuthor = normalizeComparableValue(comment.author?.displayName || comment.author?.emailAddress);
    const normalizedAttachmentAuthor = normalizeComparableValue(attachment.author?.displayName || attachment.author?.emailAddress);
    if (normalizedCommentAuthor && normalizedAttachmentAuthor && normalizedCommentAuthor === normalizedAttachmentAuthor) {
      score += 45;
    }

    const commentCreatedAt = comment.created ? new Date(comment.created).getTime() : null;
    const attachmentCreatedAt = attachment.created ? new Date(attachment.created).getTime() : null;
    if (commentCreatedAt && attachmentCreatedAt) {
      const diffMinutes = Math.abs(commentCreatedAt - attachmentCreatedAt) / 60000;
      if (diffMinutes <= 2) score += 35;
      else if (diffMinutes <= 10) score += 28;
      else if (diffMinutes <= 60) score += 18;
      else if (diffMinutes <= 24 * 60) score += 8;
    }

    // Whether the comment's text names the attachment's file: told next to the plaintext.
    if (comment.namesAttachmentIds.includes(attachment.id)) {
      score += 20;
    }

    if (remainingAttachmentCount === 1) {
      score += 12;
    }

    if (totalMediaRefCount === 1) {
      score += 8;
    }

    if (mediaRef.width || mediaRef.height) {
      score += 2;
    }

    return score;
  }

  private buildCommentAttachmentPlan(
    issue: JiraIssue,
    comment: JiraComment,
    issueAttachments: JiraAttachment[],
  ): { matches: JiraCommentAttachmentMatch[]; warnings: string[] } {
    const mediaRefs: JiraCommentMediaRef[] = comment.mediaRefs;
    if (mediaRefs.length === 0 || issueAttachments.length === 0) {
      return { matches: [], warnings: [] };
    }

    const matches: JiraCommentAttachmentMatch[] = [];
    const warnings: string[] = [];
    const unassignedAttachmentIds = new Set(issueAttachments.map(attachment => attachment.id));
    const SCORE_THRESHOLD = 55;
    const AMBIGUITY_GAP = 8;

    for (const mediaRef of mediaRefs) {
      const candidates = issueAttachments
        .filter(attachment => unassignedAttachmentIds.has(attachment.id))
        .map(attachment => ({
          attachment,
          score: this.scoreCommentAttachmentCandidate(
            comment,
            mediaRef,
            attachment,
            unassignedAttachmentIds.size,
            mediaRefs.length,
          ),
        }))
        .sort((left, right) => right.score - left.score);

      const best = candidates[0];
      const secondBest = candidates[1];

      if (!best || best.score < SCORE_THRESHOLD) {
        warnings.push(
          `Skipped ambiguous comment attachment mapping for ${issue.key} comment ${comment.id} media ${mediaRef.mediaId}: no candidate crossed score threshold`,
        );
        continue;
      }

      if (secondBest && best.score - secondBest.score < AMBIGUITY_GAP) {
        warnings.push(
          `Skipped ambiguous comment attachment mapping for ${issue.key} comment ${comment.id} media ${mediaRef.mediaId}: candidates ${best.attachment.id} and ${secondBest.attachment.id} scored too closely (${best.score} vs ${secondBest.score})`,
        );
        continue;
      }

      unassignedAttachmentIds.delete(best.attachment.id);
      matches.push({ mediaRef, attachment: best.attachment, score: best.score });
    }

    return { matches, warnings };
  }

  private async importCommentAttachments(
    externalSourceId: string,
    issue: JiraIssue,
    conversationId: string,
    ticketId: string,
    comments: JiraComment[],
    commentMessageMap: Map<string, string>,
    fallbackUserId: string,
    unresolvedUsers: Map<string, UnresolvedJiraUser>,
    workspaceId: string,
  ): Promise<{ imported: number; skipped: number; warnings: string[] }> {
    const issueAttachments: JiraAttachment[] = Array.isArray(issue.fields.attachment)
      ? issue.fields.attachment
      : [];

    let imported = 0;
    let skipped = 0;
    const warnings: string[] = [];
    await this.preloadMappedAttachmentsByExternalIds(
      externalSourceId,
      comments.flatMap(comment => {
        const messageId = commentMessageMap.get(comment.id);
        if (!messageId) return [];

        return issueAttachments.map(attachment => ({
          externalId: this.buildCommentAttachmentExternalId(issue.id, comment.id, attachment.id),
          entityId: messageId,
          attachmentId: attachment.id,
        }));
      }),
    );

    await this.preloadMappedAttachmentsByExternalIds(
      externalSourceId,
      issueAttachments.map(attachment => ({
        externalId: this.buildTicketAttachmentExternalId(issue.id, attachment.id),
        entityId: ticketId,
        attachmentId: attachment.id,
      })),
    );

	    const plannedMatches: Array<{
      messageId: string;
      commentId: string;
      mediaRef: JiraCommentMediaRef;
      attachment: JiraAttachment;
      score: number;
    }> = [];
    const seenMatchKeys = new Set<string>();

	    for (const comment of comments) {
      const messageId = commentMessageMap.get(comment.id);
      if (!messageId) continue;

      const attachmentPlan = this.buildCommentAttachmentPlan(issue, comment, issueAttachments);
      warnings.push(...attachmentPlan.warnings);
      if (attachmentPlan.matches.length === 0) continue;

      for (const { mediaRef, attachment, score } of attachmentPlan.matches) {
        const matchKey = `${messageId}:${attachment.id}`;
        if (seenMatchKeys.has(matchKey)) {
          continue;
        }

        seenMatchKeys.add(matchKey);
        plannedMatches.push({
          messageId,
          commentId: comment.id,
          mediaRef,
          attachment,
          score,
        });
      }
	    }

	    // Soft-delete comment-attachment mappings that no longer match the current comment bodies.
	    // This also undeletes if an attachment becomes embedded again.
	    const desiredCommentAttachmentExternalIds = new Set(
	      plannedMatches.map(match =>
	        this.buildCommentAttachmentExternalId(issue.id, match.commentId, match.attachment.id),
	      ),
	    );
	    await this.syncDeletedCommentAttachments(externalSourceId, issue.id, desiredCommentAttachmentExternalIds);

	    await this.preloadMappedAttachmentsByExternalIds(
	      externalSourceId,
	      plannedMatches.map(plannedMatch => ({
	        externalId: this.buildCommentAttachmentExternalId(issue.id, plannedMatch.commentId, plannedMatch.attachment.id),
	        entityId: plannedMatch.messageId,
        attachmentId: plannedMatch.attachment.id,
      })),
    );

    const downloadCache = new Map<
      string,
      Promise<{ storagePath: string; size: number; mimeType: string }>
    >();
    const getDownloadedAttachment = (
      attachment: JiraAttachment,
    ): Promise<{ storagePath: string; size: number; mimeType: string }> => {
      const cachedDownload = downloadCache.get(attachment.id);
      if (cachedDownload) {
        return cachedDownload;
      }

      const downloadPromise = this.jiraClient.downloadAttachment(attachment, issue.key);
      downloadCache.set(attachment.id, downloadPromise);
      return downloadPromise;
    };

    const attachmentResults = await mapWithConcurrency(
      plannedMatches,
      ATTACHMENT_IMPORT_CONCURRENCY,
      async plannedMatch => {
        const commentAttachmentExternalId = this.buildCommentAttachmentExternalId(
          issue.id,
          plannedMatch.commentId,
          plannedMatch.attachment.id,
        );
	        const existing = await this.findExistingAttachment(plannedMatch.messageId, plannedMatch.attachment.id);
	        if (existing && !existing.isDeleted) {
	          this.queueExternalMapping({
	            externalSourceId,
	            externalId: commentAttachmentExternalId,
	            externalThreadId: this.buildIssueThreadExternalId(issue.id),
	            entityId: existing.id,
            direction: MessageDirection.INCOMING,
            entityType: ExternalEntityType.ATTACHMENT,
          });
          return { status: 'skipped' as const, messageId: plannedMatch.messageId };
        }

        const ticketLevelAttachment = await this.findExistingAttachment(ticketId, plannedMatch.attachment.id);
        const attachmentData = ticketLevelAttachment
          ? {
              size: ticketLevelAttachment.size,
              mimeType: ticketLevelAttachment.mimetype,
              url: ticketLevelAttachment.url,
            }
          : await (async () => {
              const downloaded = await getDownloadedAttachment(plannedMatch.attachment);
              return {
                size: downloaded.size,
                mimeType: downloaded.mimeType,
                url: downloaded.storagePath,
              };
            })();

        const uploadedBy = await this.userResolver.resolveUser(
          plannedMatch.attachment.author,
          fallbackUserId,
          unresolvedUsers,
          issue.key,
        );
        const createdAttachmentId = randomUUID();

        return {
          status: 'imported' as const,
          messageId: plannedMatch.messageId,
          createdAttachmentId,
          attachmentRow: {
            id: createdAttachmentId,
            entityId: plannedMatch.messageId,
            entityType: AttachmentEntityType.CHAT,
            originalFilename: this.attachmentFilename(issue, plannedMatch.attachment),
            size: attachmentData.size,
            mimetype: attachmentData.mimeType,
            url: attachmentData.url,
            uploadedByUserId: uploadedBy,
            createdBy: uploadedBy,
            storageProvider: config.fileStorage.provider,
            conversationId,
            workspaceId,
            width: plannedMatch.mediaRef.width,
            height: plannedMatch.mediaRef.height,
            createdAt: plannedMatch.attachment.created ? new Date(plannedMatch.attachment.created) : new Date(),
          },
          externalId: commentAttachmentExternalId,
          jiraAttachmentId: plannedMatch.attachment.id,
          uploadedBy,
        };
      },
    );

    const attachmentsToCreate = attachmentResults.filter(
      (result): result is Extract<typeof result, { status: 'imported' }> => result.status === 'imported',
    );
    if (attachmentsToCreate.length > 0) {
      await db.messageAttachment.createMany({
        data: attachmentsToCreate.map(result => result.attachmentRow),
      });
    }

    const messageIdsWithImportedAttachments = new Set<string>();
    for (const result of attachmentResults) {
      if (result.status === 'imported') {
        imported += 1;
        messageIdsWithImportedAttachments.add(result.messageId);
        this.existingAttachmentsByKey.set(
          this.buildAttachmentCacheKey(result.messageId, result.jiraAttachmentId),
          {
            id: result.createdAttachmentId,
            size: result.attachmentRow.size,
            mimetype: result.attachmentRow.mimetype,
            url: result.attachmentRow.url,
          },
        );
        this.queueExternalMapping({
          externalSourceId,
          externalId: result.externalId,
          externalThreadId: this.buildIssueThreadExternalId(issue.id),
          entityId: result.createdAttachmentId,
          direction: MessageDirection.INCOMING,
          entityType: ExternalEntityType.ATTACHMENT,
        });
        queueJiraImportAttachmentVespaJob(result.createdAttachmentId, result.uploadedBy, result.attachmentRow.mimetype, workspaceId);
      } else {
        skipped += 1;
      }
    }

    await Promise.all(
      Array.from(messageIdsWithImportedAttachments).map(messageId =>
        db.message.update({
          where: { messageId },
          data: { hasAttachment: true },
        }),
      ),
    );

    return { imported, skipped, warnings };
  }

  private async importAttachments(
    externalSourceId: string,
    issue: JiraIssue,
    ticketId: string,
    conversationId: string,
    fallbackUserId: string,
    unresolvedUsers: Map<string, UnresolvedJiraUser>,
    workspaceId: string,
	  ): Promise<{ imported: number; skipped: number }> {
	    const attachments: JiraAttachment[] = Array.isArray(issue.fields.attachment)
	      ? issue.fields.attachment
	      : [];

	    // Soft-delete attachments that were previously imported but are no longer present on the Jira issue.
	    // Also undelete if an attachment re-appears.
	    await this.syncDeletedTicketAttachments(
	      externalSourceId,
	      issue.id,
	      new Set(attachments.map(attachment => attachment.id)),
	    );

    await this.preloadMappedAttachmentsByExternalIds(
      externalSourceId,
      attachments.map(attachment => ({
        externalId: this.buildTicketAttachmentExternalId(issue.id, attachment.id),
        entityId: ticketId,
        attachmentId: attachment.id,
      })),
    );

    let imported = 0;
    let skipped = 0;
    const attachmentsToCreate: Array<{
      id: string;
      attachmentId: string;
      entityId: string;
      entityType: AttachmentEntityType;
      originalFilename: string;
      size: number;
      mimetype: string;
      url: string;
      uploadedByUserId: string;
      createdBy: string;
      storageProvider: string;
      conversationId: string;
      workspaceId: string;
      createdAt: Date;
    }> = [];
    const attachmentsToImport: JiraAttachment[] = [];

	    for (const attachment of attachments) {
	      const attachmentExternalId = this.buildTicketAttachmentExternalId(issue.id, attachment.id);
	      const existing = await this.findExistingAttachment(ticketId, attachment.id);
	      if (existing && !existing.isDeleted) {
	        this.queueExternalMapping({
	          externalSourceId,
	          externalId: attachmentExternalId,
	          externalThreadId: this.buildIssueThreadExternalId(issue.id),
	          entityId: existing.id,
          direction: MessageDirection.INCOMING,
          entityType: ExternalEntityType.ATTACHMENT,
        });
	        skipped += 1;
	        continue;
	      }

	      attachmentsToImport.push(attachment);
	    }

    const preparedAttachments = await mapWithConcurrency(
      attachmentsToImport,
      ATTACHMENT_IMPORT_CONCURRENCY,
      async attachment => {
        const uploadedBy = await this.userResolver.resolveUser(attachment.author, fallbackUserId, unresolvedUsers, issue.key);
        const downloaded = await this.jiraClient.downloadAttachment(attachment, issue.key);

        return {
          id: randomUUID(),
          attachmentId: attachment.id,
          entityId: ticketId,
          entityType: AttachmentEntityType.TICKET,
          originalFilename: this.attachmentFilename(issue, attachment),
          size: downloaded.size,
          mimetype: downloaded.mimeType,
          url: downloaded.storagePath,
          uploadedByUserId: uploadedBy,
          createdBy: uploadedBy,
          storageProvider: config.fileStorage.provider,
          conversationId,
          workspaceId,
          createdAt: attachment.created ? new Date(attachment.created) : new Date(),
        };
      },
    );

    attachmentsToCreate.push(...preparedAttachments);

    if (attachmentsToCreate.length > 0) {
      await db.messageAttachment.createMany({
        data: attachmentsToCreate.map(({ attachmentId: _attachmentId, ...attachmentData }) => attachmentData),
      });

      attachmentsToCreate.forEach(attachment => {
        this.existingAttachmentsByKey.set(
          this.buildAttachmentCacheKey(ticketId, attachment.attachmentId),
          {
            id: attachment.id,
            size: attachment.size,
            mimetype: attachment.mimetype,
            url: attachment.url,
          },
        );
        this.queueExternalMapping({
          externalSourceId,
          externalId: this.buildTicketAttachmentExternalId(issue.id, attachment.attachmentId),
          externalThreadId: this.buildIssueThreadExternalId(issue.id),
          entityId: attachment.id,
          direction: MessageDirection.INCOMING,
          entityType: ExternalEntityType.ATTACHMENT,
        });
      });
      this.queueAttachmentVespaJobs(
        attachmentsToCreate.map(attachment => ({
          attachmentId: attachment.id,
          userId: attachment.uploadedByUserId,
          mimetype: attachment.mimetype,
          workspaceId: attachment.workspaceId,
        })),
      );
      imported += attachmentsToCreate.length;
    }

    return { imported, skipped };
  }

  private async preloadRelationshipIssueTickets(
    externalSourceId: string,
    issues: JiraIssue[],
  ): Promise<void> {
    const issueRefs = new Map<string, { issueId: string; issueKey: string }>();

    for (const issue of issues) {
      if (issue.id && issue.key) {
        issueRefs.set(issue.id, { issueId: issue.id, issueKey: issue.key });
      }

      const issueLinks: JiraIssueLink[] = Array.isArray(issue.fields.issuelinks)
        ? issue.fields.issuelinks
        : [];
      for (const link of issueLinks) {
        const targetIssue = link.outwardIssue || link.inwardIssue;
        if (!targetIssue?.id || !targetIssue?.key) continue;
        issueRefs.set(targetIssue.id, { issueId: targetIssue.id, issueKey: targetIssue.key });
      }
    }

    await this.preloadTicketRecordsByIssueRefs(externalSourceId, Array.from(issueRefs.values()));
  }

  private mapJiraIssueLinkRelation(link: JiraIssueLink): {
    targetIssue: { id: string; key: string } | null;
    relationType: TicketReferenceRelation;
    jiraDirection: 'inward' | 'outward' | 'unknown';
    jiraLabel: string | null;
    jiraTypeName: string | null;
  } {
    const linkedIssue = link.outwardIssue || link.inwardIssue || null;
    const jiraDirection = link.outwardIssue
      ? 'outward'
      : link.inwardIssue
        ? 'inward'
        : 'unknown';
    const jiraLabel =
      jiraDirection === 'outward'
        ? link.type?.outward || link.type?.name || null
        : jiraDirection === 'inward'
          ? link.type?.inward || link.type?.name || null
          : link.type?.name || null;
    const normalizedLabel = normalizeComparableValue(jiraLabel);
    const normalizedTypeName = normalizeComparableValue(link.type?.name || '');
    const duplicateHints = [normalizedLabel, normalizedTypeName].filter(Boolean);

    let relationType: TicketReferenceRelation = TicketReferenceRelation.LINKED;
    if (
      duplicateHints.some(
        value =>
          value.includes('duplicate') ||
          value.includes('duplicated') ||
          value.includes('isduplicatedby') ||
          value.includes('duplicates'),
      )
    ) {
      relationType = TicketReferenceRelation.DUPLICATE_CONFIRMED;
    } else if (
      duplicateHints.some(
        value => value.includes('similar') || value.includes('possibleduplicate') || value.includes('relatedduplicate'),
      )
    ) {
      relationType = TicketReferenceRelation.DUPLICATE_POSSIBLE;
    }

    return {
      targetIssue: linkedIssue,
      relationType,
      jiraDirection,
      jiraLabel,
      jiraTypeName: link.type?.name || null,
    };
  }

  private async importRelationships(
    externalSourceId: string,
    issues: JiraIssue[],
    actorUserId: string,
    jiraProjectKey: string,
  ): Promise<number> {
	    const relationshipCandidates: Array<{
	      sourceTicketId: string;
	      targetTicketId: string;
	      relationType: TicketReferenceRelation;
	      activityValue: Record<string, any>;
	      workspaceId: string;
	    }> = [];
	    const relationshipTicketIds = new Set<string>();
	    const migratedTicketIds = new Set<string>();

	    for (const issue of issues) {
	      const sourceTicket = await this.findExistingTicketByJiraId(externalSourceId, issue.id, issue.key);
	      if (!sourceTicket) continue;
	      relationshipTicketIds.add(sourceTicket.id);
	      migratedTicketIds.add(sourceTicket.id);

	      const issueLinks: JiraIssueLink[] = Array.isArray(issue.fields.issuelinks)
	        ? issue.fields.issuelinks
	        : [];

	      for (const link of issueLinks) {
        const mappedLink = this.mapJiraIssueLinkRelation(link);
        if (!mappedLink.targetIssue) continue;

	        const targetTicket = await this.findExistingTicketByJiraId(
          externalSourceId,
          mappedLink.targetIssue.id,
          mappedLink.targetIssue.key,
	        );
	        if (!targetTicket || targetTicket.id === sourceTicket.id) continue;
	        relationshipTicketIds.add(targetTicket.id);

        const normalizedPair = normalizeTicketReferencePair(
          sourceTicket.id,
          targetTicket.id,
          mappedLink.relationType,
        );

	        relationshipCandidates.push({
	          sourceTicketId: normalizedPair.sourceTicketId,
	          targetTicketId: normalizedPair.targetTicketId,
	          relationType: mappedLink.relationType,
	          workspaceId: sourceTicket.workspaceId,
	          activityValue: {
            action: 'imported_from_jira',
            relationType: mappedLink.relationType,
            targetTicketId: targetTicket.id,
            targetTicketTitle: targetTicket.title,
            targetTicketXyneId: targetTicket.xyneId,
            jiraLinkTypeName: mappedLink.jiraTypeName,
            jiraLinkLabel: mappedLink.jiraLabel,
            jiraDirection: mappedLink.jiraDirection,
            jiraLinkId: link.id || null,
            jiraSourceIssueId: issue.id,
            jiraSourceIssueKey: issue.key,
            jiraTargetIssueId: mappedLink.targetIssue.id,
            jiraTargetIssueKey: mappedLink.targetIssue.key,
          },
	        });
	      }
	    }

	    const sourceTicketIds = [...migratedTicketIds];
	    if (sourceTicketIds.length === 0) {
	      logger.info(`${buildJiraMigrationProjectLogPrefix(jiraProjectKey)} Relationship import completed`, {
	        linkedTickets: 0,
	        totalIssues: issues.length,
	      });
	      return 0;
	    }

	    // For unlink support we need to see *all* existing mappings for the migrated source tickets,
	    // not just those still present in Jira.
	    const TICKET_REFERENCE_LOOKUP_CHUNK_SIZE = 8000;
	    const existingMappingsChunks = await Promise.all(
	      chunkArray(sourceTicketIds, TICKET_REFERENCE_LOOKUP_CHUNK_SIZE).map(chunk =>
	        db.ticketReferenceMapping.findMany({
	          where: {
	            OR: [{ sourceTicketId: { in: chunk } }, { targetTicketId: { in: chunk } }],
	          },
	          select: {
	            sourceTicketId: true,
	            targetTicketId: true,
	            relationType: true,
	          },
	        }),
	      ),
	    );
	    const existingMappings = Array.from(
	      new Map(
	        existingMappingsChunks
	          .flat()
	          .map(mapping => [
	            `${mapping.sourceTicketId}:${mapping.targetTicketId}:${mapping.relationType}`,
	            mapping,
	          ]),
	      ).values(),
	    );

	    const existingMappingKeys = new Set(
	      existingMappings.map(mapping => `${mapping.sourceTicketId}:${mapping.targetTicketId}:${mapping.relationType}`),
	    );
    const seenMappingKeys = new Set<string>();
    const desiredMappingKeys = new Set(
      relationshipCandidates.map(
        candidate => `${candidate.sourceTicketId}:${candidate.targetTicketId}:${candidate.relationType}`,
      ),
    );
    const mappingsToCreate: Array<{
      sourceTicketId: string;
      targetTicketId: string;
      relationType: TicketReferenceRelation;
      createdBy: string;
      workspaceId: string;
    }> = [];
    const activitiesToCreate: Array<{
      ticketId: string;
      updatedBy: string;
      activityType: ActivityType;
      value: Record<string, any>;
      workspaceId: string;
    }> = [];

    for (const candidate of relationshipCandidates) {
      const mappingKey = `${candidate.sourceTicketId}:${candidate.targetTicketId}:${candidate.relationType}`;
      if (existingMappingKeys.has(mappingKey) || seenMappingKeys.has(mappingKey)) {
        continue;
      }

      seenMappingKeys.add(mappingKey);
      mappingsToCreate.push({
        sourceTicketId: candidate.sourceTicketId,
        targetTicketId: candidate.targetTicketId,
        relationType: candidate.relationType,
        createdBy: actorUserId,
        workspaceId: candidate.workspaceId,
      });
      activitiesToCreate.push({
        ticketId: candidate.sourceTicketId,
        updatedBy: actorUserId,
        activityType: ActivityType.REFERENCE_TICKET,
        value: candidate.activityValue,
        workspaceId: candidate.workspaceId,
      });
    }

	    if (mappingsToCreate.length > 0) {
	      await db.ticketReferenceMapping.createMany({
	        data: mappingsToCreate,
	        skipDuplicates: true,
	      });
	    }

    // Remove stale reference mappings for Jira-migrated tickets when Jira links are removed.
    // Only removes mappings where BOTH endpoints are Jira-imported tickets for this externalSourceId.
	    const endpointTicketIds = new Set<string>(migratedTicketIds);
	    for (const mapping of existingMappings) {
	      endpointTicketIds.add(mapping.sourceTicketId);
	      endpointTicketIds.add(mapping.targetTicketId);
	    }

	    const endpointTicketIdList = Array.from(endpointTicketIds);
	    const externalMessageChunks = await Promise.all(
	      chunkArray(endpointTicketIdList, TICKET_REFERENCE_LOOKUP_CHUNK_SIZE).map(chunk =>
	        db.externalMessage.findMany({
	          where: {
	            externalSourceId,
	            entityType: ExternalEntityType.TICKET,
	            entityId: { in: chunk },
	          },
	          select: { entityId: true },
	        }),
	      ),
	    );
	    const jiraImportedTicketIds = new Set(
	      externalMessageChunks
	        .flat()
	        .map(row => row.entityId)
	        .filter((id): id is string => Boolean(id)),
	    );

    const staleMappingsToDelete = existingMappings.filter(mapping => {
      if (!jiraImportedTicketIds.has(mapping.sourceTicketId)) return false;
      if (!jiraImportedTicketIds.has(mapping.targetTicketId)) return false;
      if (!migratedTicketIds.has(mapping.sourceTicketId) && !migratedTicketIds.has(mapping.targetTicketId)) return false;
      const key = `${mapping.sourceTicketId}:${mapping.targetTicketId}:${mapping.relationType}`;
      return !desiredMappingKeys.has(key);
    });
		    if (staleMappingsToDelete.length > 0) {
		      // Chunk deletes to avoid "too many bind variables" assertion violations.
		      const DELETE_CHUNK_SIZE = 5000;
		      const deleteChunks = chunkArray(staleMappingsToDelete, DELETE_CHUNK_SIZE);
		      for (const chunk of deleteChunks) {
		        await db.ticketReferenceMapping.deleteMany({
		          where: {
		            OR: chunk.map(mapping => ({
		              sourceTicketId: mapping.sourceTicketId,
		              targetTicketId: mapping.targetTicketId,
		              relationType: mapping.relationType,
		            })),
		          },
		        });
		      }
		    }

	    if (activitiesToCreate.length > 0) {
	      await db.ticketActivity.createMany({
	        data: activitiesToCreate as any,
	      });
	    }

    logger.info(`${buildJiraMigrationProjectLogPrefix(jiraProjectKey)} Relationship import completed`, {
      linkedTickets: mappingsToCreate.length,
      totalIssues: issues.length,
    });

    return mappingsToCreate.length;
  }

  private async createSubTicketMappings(
    externalSourceId: string,
    issues: JiraIssue[],
    actorUserId: string,
    fieldDefinitions: JiraFieldDefinition[],
    jiraProjectKey: string,
  ): Promise<number> {
    const issueIdByKey = new Map(
      issues
        .filter(issue => Boolean(issue.key) && Boolean(issue.id))
        .map(issue => [issue.key.trim().toUpperCase(), issue.id] as const),
    );
    const parentIssueRefs = Array.from(
      new Map(
        issues
          .map(issue => {
            const parentIssueKey = resolveJiraParentIssueKey(issue, fieldDefinitions);
            if (!parentIssueKey) return null;

            const parentIssueId = issueIdByKey.get(parentIssueKey);
            if (!parentIssueId) return null;

            return [parentIssueId, { issueId: parentIssueId, issueKey: parentIssueKey }] as const;
          })
          .filter((entry): entry is readonly [string, { issueId: string; issueKey: string }] => Boolean(entry)),
      ).values(),
    );
    await this.preloadTicketRecordsByIssueRefs(externalSourceId, parentIssueRefs);

    let createdSubTickets = 0;
    const seenMappingKeys = new Set<string>();
    const mappingsToCreate: Array<{ ticketId: string; subTicketId: string; workspaceId: string }> = [];
    const activitiesToCreate: Array<{
      ticketId: string;
      updatedBy: string;
      activityType: ActivityType;
      value: Record<string, any>;
      workspaceId: string;
    }> = [];
    const candidates: Array<{
      issue: JiraIssue;
      childTicket: CachedTicketRecord;
      parentTicket: CachedTicketRecord;
    }> = [];
    const childTicketByIssueId = new Map<string, CachedTicketRecord>();

    for (const issue of issues) {
      const issueLogPrefix = buildJiraMigrationIssueLogPrefix(jiraProjectKey, issue);
      const parentIssueKey = resolveJiraParentIssueKey(issue, fieldDefinitions);
      const childTicket = await this.findExistingTicketByJiraId(externalSourceId, issue.id, issue.key);
      if (!childTicket) continue;
      childTicketByIssueId.set(issue.id, childTicket);

      if (!parentIssueKey) continue;

      const parentTicket = this.getCachedTicketRecord(parentIssueKey, parentIssueKey);
      if (!parentTicket) {
        logger.warn(`${issueLogPrefix} Parent ticket not found for Jira parent-child mapping`, {
          issueKey: issue.key,
          parentIssueKey,
        });
        continue;
      }

      candidates.push({ issue, childTicket, parentTicket });
    }

    const childTickets = Array.from(childTicketByIssueId.values());
    const childTicketIds = [...new Set(childTickets.map(ticket => ticket.id))];
    if (childTicketIds.length === 0) {
      return 0;
    }
    const existingSubTickets = childTicketIds.length > 0
      ? await db.subTicket.findMany({
          where: {
            mappedTicketId: { in: childTicketIds },
          },
        })
      : [];
    const existingSubTicketsByMappedTicketId = new Map(
      existingSubTickets.map(subTicket => [subTicket.mappedTicketId, subTicket]),
    );

    const existingParentTicketIds = [...new Set(
      candidates.map(candidate => candidate.parentTicket.id).filter(Boolean),
    )];
    const existingSubTicketIds = [...new Set(existingSubTickets.map(subTicket => subTicket.id))];
    const existingMappings =
      existingParentTicketIds.length > 0 && existingSubTicketIds.length > 0
        ? await db.ticketSubTicketMapping.findMany({
            where: {
              subTicketId: { in: existingSubTicketIds },
            },
            select: {
              ticketId: true,
              subTicketId: true,
            },
          })
        : [];
    const existingMappingKeys = new Set(
      existingMappings.map(mapping => `${mapping.ticketId}:${mapping.subTicketId}`),
    );

    for (const candidate of candidates) {
      const existingSubTicket = existingSubTicketsByMappedTicketId.get(candidate.childTicket.id);
      if (existingSubTicket) {
        const mappingKey = `${candidate.parentTicket.id}:${existingSubTicket.id}`;
        if (!existingMappingKeys.has(mappingKey) && !seenMappingKeys.has(mappingKey)) {
          seenMappingKeys.add(mappingKey);
          mappingsToCreate.push({
            ticketId: candidate.parentTicket.id,
            subTicketId: existingSubTicket.id,
            workspaceId: candidate.parentTicket.workspaceId,
          });
        }
        continue;
      }

      // The ticket's description is copied as stored (ciphertext under the same workspace key, kept
      // as it is on write); only the id comes back, so nothing stored is opened.
      const subTicket = await db.subTicket.create({
        data: {
          title: candidate.childTicket.title,
          description: candidate.childTicket.description ?? null,
          mappedTicketId: candidate.childTicket.id,
          createdBy: candidate.childTicket.createdBy,
          updatedBy: actorUserId,
          conversationId: candidate.childTicket.conversationId,
          assignedTo: candidate.childTicket.assignedTo || null,
          workspaceId: candidate.childTicket.workspaceId,
        },
        select: { id: true },
      });

      const mappingKey = `${candidate.parentTicket.id}:${subTicket.id}`;
      if (!seenMappingKeys.has(mappingKey)) {
        seenMappingKeys.add(mappingKey);
        mappingsToCreate.push({
          ticketId: candidate.parentTicket.id,
          subTicketId: subTicket.id,
          workspaceId: candidate.parentTicket.workspaceId,
        });
      }

      activitiesToCreate.push({
        ticketId: candidate.parentTicket.id,
        updatedBy: actorUserId,
        activityType: ActivityType.SUBTICKET_CREATED,
        value: {
          subTicketId: subTicket.id,
          subTicketTitle: candidate.childTicket.title,
          jiraIssueKey: candidate.issue.key,
          mappedTicketId: candidate.childTicket.id,
          mappedTicketXyneId: candidate.childTicket.xyneId,
        },
        workspaceId: candidate.parentTicket.workspaceId,
      });

      createdSubTickets += 1;
    }

    if (mappingsToCreate.length > 0) {
      await db.ticketSubTicketMapping.createMany({
        data: mappingsToCreate,
      });
    }

    if (activitiesToCreate.length > 0) {
      await db.ticketActivity.createMany({
        data: activitiesToCreate as any,
      });
    }

    return createdSubTickets;
  }

  private async ensureExternalSource(
    jiraProjectKey: string,
    channelId: string,
    boardId: string,
  ): Promise<{ externalSourceId: string; created: boolean }> {
    const externalSourceName = `jira-${jiraProjectKey}-${channelId}`.toLowerCase();
    const existingSource = await this.externalSourceRepository.findByName(externalSourceName);

    if (existingSource) {
      await this.externalSourceRepository.update(existingSource.id, {
        displayName: `Jira (${jiraProjectKey})`,
        channelId,
        boardId,
        isActive: true,
      });
      return {
        externalSourceId: existingSource.id,
        created: false,
      };
    }

    const createdSource = await this.externalSourceRepository.create({
      name: externalSourceName,
      sourceType: 'jira',
      displayName: `Jira (${jiraProjectKey})`,
      channelId,
      boardId,
      credentials: encrypt(
        JSON.stringify({
          baseUrl: config.jira.baseUrl,
          projectKey: jiraProjectKey,
        }),
      ),
    });

    return {
      externalSourceId: createdSource.id,
      created: true,
    };
  }

  private async flushPendingExternalMappings(): Promise<void> {
    if (this.pendingExternalMappings.length === 0) {
      return;
    }

    const pendingMappings = this.pendingExternalMappings;
    this.pendingExternalMappings = [];

    const workspaceId = this.currentWorkspaceId;
    if (!workspaceId) throw new Error('workspaceId required: no active migration run context');

    await db.externalMessage.createMany({
      data: pendingMappings.map(mapping => ({
        externalSourceId: mapping.externalSourceId,
        externalId: mapping.externalId,
        externalThreadId: mapping.externalThreadId,
        messageId: mapping.entityId,
        entityId: mapping.entityId,
        direction: mapping.direction,
        entityType: mapping.entityType,
        workspaceId,
      })),
      skipDuplicates: true,
    });
  }

  private async ensureTicketExternalMapping(
    externalSourceId: string,
    issue: JiraIssue,
    ticketId: string,
    conversationId?: string,
  ): Promise<void> {
    this.queueExternalMapping({
      externalSourceId,
      externalId: issue.id,
      externalThreadId: this.buildIssueThreadExternalId(issue.id),
      entityId: ticketId,
      direction: MessageDirection.INCOMING,
      entityType: ExternalEntityType.TICKET,
    });

    if (conversationId) {
      const rootMessageExternalId = this.buildIssueRootMessageExternalId(issue.id);
      const cachedRootMessageId = this.getCachedExternalEntityId(rootMessageExternalId, ExternalEntityType.MESSAGE);
      if (!cachedRootMessageId) {
        const conversation = await db.conversation.findUnique({
          where: { conversationId },
          select: { initialMessageId: true },
        });

        if (conversation?.initialMessageId) {
          this.queueExternalMapping({
            externalSourceId,
            externalId: rootMessageExternalId,
            externalThreadId: this.buildIssueThreadExternalId(issue.id),
            entityId: conversation.initialMessageId,
            direction: MessageDirection.INCOMING,
            entityType: ExternalEntityType.MESSAGE,
          });
        }
      }
    }

    if (this.pendingExternalMappings.length >= 25) {
      await this.flushPendingExternalMappings();
    }
  }

  async execute(
    input: JiraMigrationExecuteInput,
    actorUserId: string,
    onProgress?: (update: JiraMigrationProgressUpdate) => Promise<void> | void,
    getControlStatus?: () => Promise<'running' | 'paused' | 'cancel_requested' | null | undefined> | 'running' | 'paused' | 'cancel_requested' | null | undefined,
  ): Promise<JiraMigrationExecuteResult> {
    const csvEmailMappings = await getCachedJiraUserEmailMappings();
    const mergedEmailMappings = {
      ...csvEmailMappings,
      ...(input.userEmailMappings || {}),
    };
    this.userResolver.setManualEmailMap(Object.keys(mergedEmailMappings).length > 0 ? mergedEmailMappings : null);
    this.resetExecutionCaches();
    const jiraProjectKey = input.jiraProjectKey.trim().toUpperCase();
    const warnings: string[] = [];
    const unresolvedUsers = new Map<string, UnresolvedJiraUser>();

    logger.info(`${buildJiraMigrationProjectLogPrefix(jiraProjectKey)} Migration started`, {
      targetProjectId: input.targetProjectId,
      targetBoardId: input.targetBoardId,
      targetChannelId: input.targetChannelId,
      issueKeysCount: input.issueKeys?.length || 0,
      dateFrom: input.dateFrom || null,
    });

    const [project, board, channel, initialStages, fieldDefinitions] = await Promise.all([
      db.project.findUnique({ where: { id: input.targetProjectId } }),
      db.board.findUnique({ where: { id: input.targetBoardId } }),
      db.channel.findUnique({ where: { id: input.targetChannelId } }),
      db.stage.findMany({
        where: { boardId: input.targetBoardId },
        orderBy: { sequenceNumber: 'asc' },
        select: {
          id: true,
          name: true,
          sequenceNumber: true,
          defaultTicketStatusV2: true,
        },
      }),
      this.jiraClient.fetchFieldDefinitions(),
    ]);

    if (!project) throw new Error('Target project not found');
    if (!board) throw new Error('Target board not found');
    if (!channel) throw new Error('Target channel not found');
    if (initialStages.length === 0) throw new Error('Target board has no stages');
    if (board.projectId !== project.id) throw new Error('Board does not belong to target project');
    // Workspace scoping: some Prisma client types in this repo omit `workspaceId` even though the DB schema
    // contains it (denormalized on Board/Channel and present on Project). Resolve it defensively.
    const workspaceId: string =
      (channel as any).workspaceId ||
      (board as any).workspaceId ||
      (project as any).workspaceId ||
      config.defaultWorkspaceId;
    this.currentWorkspaceId = workspaceId;

    const normalizedStatusV2Mappings = new Map<string, TicketStatusV2>();
    for (const [rawStatus, rawStatusV2] of Object.entries(input.statusV2Mappings || {})) {
      const normalizedStatus = normalize(rawStatus || '');
      const parsedStatusV2 = parseTicketStatusV2(rawStatusV2 || '');

      if (!normalizedStatus || !parsedStatusV2) {
        continue;
      }
      normalizedStatusV2Mappings.set(normalizedStatus, parsedStatusV2);
    }

    if (normalizedStatusV2Mappings.size === 0) {
      throw new Error('Migration requires explicit Jira status to StatusV2 mappings');
    }

    const skippedCustomFieldIds = new Set(
      (input.skipCustomFieldIds || []).map(fieldId => fieldId.trim()).filter(Boolean),
    );

    const parentFieldIds = fieldDefinitions
      .filter(field => {
        const normalizedName = normalize(field.name || '');
        const normalizedCustom = normalize(field.schema?.custom || '');
        return (
          normalizedName === 'epiclink' ||
          normalizedName === 'epic_link' ||
          normalizedName === 'epiclinkdeprecated' ||
          normalizedCustom.includes('epiclink')
        );
      })
      .map(field => field.id);

    const sprintFieldIds = fieldDefinitions
      .filter(field => {
        const normalizedCustom = normalize(field.schema?.custom || '');
        const normalizedName = normalize(field.name || '');
        return normalizedCustom.includes('ghsprint') || normalizedName === 'sprint';
      })
      .map(field => field.id);

    const readOptions = { workspaceId, customFields: jiraCustomFieldKinds(fieldDefinitions) };

    for (const sprintFieldId of sprintFieldIds) {
      skippedCustomFieldIds.add(sprintFieldId);
    }

    const {
      externalSourceId,
      created: externalSourceCreated,
    } = await this.ensureExternalSource(jiraProjectKey, channel.id, board.id);

	    const fallbackUser = await this.userRepository.findByEmail(JIRA_MIGRATION_FALLBACK_EMAIL, workspaceId);
	    const fallbackUserId = fallbackUser?.id || actorUserId;
    if (!fallbackUser) {
      logger.warn(`${buildJiraMigrationProjectLogPrefix(jiraProjectKey)} Configured fallback user not found; using actor user`, {
        configuredFallbackEmail: JIRA_MIGRATION_FALLBACK_EMAIL,
        actorUserId,
      });
    }

	    await this.userResolver.warmUserResolutionLookup();
	    const initialTicketMessageSenderId = fallbackUserId;

    let jiraStatusOrder: string[] | null = null;
    if (Array.isArray(input.jiraStatusSequence) && input.jiraStatusSequence.length > 0) {
      jiraStatusOrder = input.jiraStatusSequence
        .map(status => normalize(status || ''))
        .filter(Boolean);
    } else {
      try {
        jiraStatusOrder = input.jiraBoardId
          ? (await this.jiraClient.fetchBoardStatusOrderById(input.jiraBoardId)) ||
            (await this.jiraClient.fetchProjectStatusOrder(jiraProjectKey))
          : (await this.jiraClient.fetchProjectBoardStatusOrder(jiraProjectKey)) ||
            (await this.jiraClient.fetchProjectStatusOrder(jiraProjectKey));
      } catch (error) {
        logger.warn(`${buildJiraMigrationProjectLogPrefix(jiraProjectKey)} Failed to fetch Jira status order; falling back to append ordering`, {
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }

    let stages: JiraStageSummary[] = [...initialStages] as JiraStageSummary[];
    const fieldMap = new Map<string, { fieldId: string; fieldType: string }>();
    let createdCount = 0;
    let reusedCount = 0;
    let totalIssues = 0;
    let processedIssues = 0;
    let importedTickets = 0;
    let skippedTickets = 0;
    let importedComments = 0;
    let skippedComments = 0;
    let importedAttachments = 0;
    let skippedAttachments = 0;
    let initialProgressPublished = false;
    const issueResults: JiraMigrationIssueResult[] = [];
    const relationshipIssues: JiraIssue[] = [];
    let stageSequence: Array<{ sequenceNumber: number; name: string; defaultTicketStatusV2: TicketStatusV2 }> =
      stages.map(stage => ({
        sequenceNumber: stage.sequenceNumber,
        name: stage.name,
        defaultTicketStatusV2: stage.defaultTicketStatusV2,
      }));

    const checkControl = async (): Promise<void> => {
      if (!getControlStatus) return;

      while (true) {
        const status = await getControlStatus();
        if (status === 'cancel_requested') {
          throw new Error('Migration stopped by user');
        }
        if (status === 'paused') {
          await sleep(1000);
          continue;
        }
        break;
      }
    };

    const publishProgress = async (
      currentIssueKey: string | null,
      currentStep: string | null,
      issueResult?: JiraMigrationIssueResult,
    ): Promise<void> => {
      if (!onProgress) return;

      await checkControl();
      await onProgress({
        totalIssues,
        processedIssues,
        importedTickets,
        skippedTickets,
        importedComments,
        skippedComments,
        importedAttachments,
        skippedAttachments,
        currentIssueKey,
        currentStep,
        stageSequence,
        warnings: [...warnings],
        ...(issueResult ? { issueResult } : {}),
      });
    };

    const ensureInitialProgress = async (): Promise<void> => {
      if (initialProgressPublished) return;
      initialProgressPublished = true;
      await publishProgress(null, 'starting');
    };

    const processIssuesChunk = async (issuesChunk: JiraIssue[]): Promise<void> => {
      if (issuesChunk.length === 0) {
        return;
      }

      await checkControl();
      relationshipIssues.push(
        ...issuesChunk.map(issue => this.buildIssueRelationshipSnapshot(issue, parentFieldIds)),
      );

      for (const issue of issuesChunk) {
        await checkControl();
        const statusName = issue.fields.status?.name?.trim();
        if (!statusName) {
          throw new Error(`Jira issue ${issue.key} is missing status; StatusV2 mapping cannot continue`);
        }

        const mappedStatusV2 = normalizedStatusV2Mappings.get(normalize(statusName));
        if (!mappedStatusV2) {
          throw new Error(
            `Missing StatusV2 mapping for Jira status '${statusName}'. Add mappings for all before migrating.`,
          );
        }
      }

      await this.preloadExistingTickets(externalSourceId, issuesChunk);
      stages = await this.ensureExactJiraStages(
        board.id,
        fallbackUserId,
        workspaceId,
        issuesChunk,
        stages,
        normalizedStatusV2Mappings,
        jiraStatusOrder ?? undefined,
        input.excludedStageNames,
      );
      stageSequence = stages.map(stage => ({
        sequenceNumber: stage.sequenceNumber,
        name: stage.name,
        defaultTicketStatusV2: stage.defaultTicketStatusV2,
      }));

      const incrementalFieldSetup = await this.ensureBoardCustomFieldsIncremental(
        board.id,
        board.name,
        fallbackUserId,
        workspaceId,
        fieldDefinitions,
        issuesChunk,
        fieldMap,
        skippedCustomFieldIds,
      );
      createdCount += incrementalFieldSetup.createdCount;
      reusedCount += incrementalFieldSetup.reusedCount;
      for (const [jiraFieldId, mapping] of incrementalFieldSetup.fieldMap.entries()) {
        fieldMap.set(jiraFieldId, mapping);
      }
      const currentFormId = incrementalFieldSetup.formId;

      const pageTicketIds = [
        ...new Set(
          issuesChunk
            .map(issue => this.getCachedTicketRecord(issue.id, issue.key)?.id)
            .filter((ticketId): ticketId is string => Boolean(ticketId)),
        ),
      ];
      const currentFieldIds = [...new Set(Array.from(fieldMap.values()).map(mapping => mapping.fieldId))];

      await Promise.all([
        this.preloadExistingExternalMappings(externalSourceId, issuesChunk),
        this.preloadExistingFormValues(pageTicketIds, currentFieldIds, board.id),
      ]);

      await ensureInitialProgress();

      for (const issue of issuesChunk) {
        await checkControl();
        const existingTicket = await this.findExistingTicketByJiraId(externalSourceId, issue.id, issue.key);
        let ticketId = existingTicket?.id;
        let conversationId = existingTicket?.conversationId;

        const reporter = issue.fields.reporter as JiraUser | undefined;
        const assignee = issue.fields.assignee as JiraUser | undefined;
        const statusName = issue.fields.status?.name || 'Open';
        const resolvedStageName = statusName;
        const mappedStatusV2 = normalizedStatusV2Mappings.get(normalize(statusName));

        if (!mappedStatusV2) {
          throw new Error(
            `Missing StatusV2 mapping for Jira status '${resolvedStageName}'. Add mappings for all before migrating.`,
          );
        }

        const mappedStage = stages.find(stage => normalize(stage.name) === normalize(resolvedStageName));
        if (!mappedStage) {
          throw new Error(
            `Stage '${resolvedStageName}' was not found or could not be created on board '${board.name}'`,
          );
        }

        // Summary and description come as their columns store them (ciphertext where encrypted).
        const summary = issue.values[jiraIssueValue.summary] || issue.key;
        const description = issue.values[jiraIssueValue.descriptionText] ?? `[Imported from Jira ${issue.key}]`;
        const rootMessageText = { adf: issue.values[jiraIssueValue.descriptionAdf], mentions: issue.description.mentions };
        const rootMessageFallback = `<p>Imported from Jira ${issue.key}</p>`;
        const createdAt = issue.fields.created ? new Date(issue.fields.created) : new Date();
        const issueResult: JiraMigrationIssueResult = {
          issueKey: issue.key,
          summary,
          status: 'completed',
          failedStep: null,
          errors: [],
        };
        const issueLogPrefix = buildJiraMigrationIssueLogPrefix(jiraProjectKey, issue);

        try {
          const resolvedReporterId = await this.userResolver.resolveUser(reporter, fallbackUserId, unresolvedUsers, issue.key);
          const resolvedAssigneeId = await this.userResolver.resolveUser(assignee, fallbackUserId, unresolvedUsers, issue.key);
          const stageMatch = {
            stageName: mappedStage.name,
            statusV2: mappedStatusV2,
          };
          let initialMessageIdForTicket: string | null = null;

          if (!existingTicket) {
            const generatedConversationId = randomUUID();
            const initialMessageId = randomUUID();
            initialMessageIdForTicket = initialMessageId;

            const rootMessageContent = this.storedMessageContent(
              await this.renderJiraMessageContent(rootMessageText, unresolvedUsers, rootMessageFallback, issue.key, workspaceId),
            );
            const initialMessageMd = await this.composeInitialMessageMd({
              messageId: initialMessageId,
              conversationId: generatedConversationId,
              workspaceId,
              senderId: initialTicketMessageSenderId,
              content: rootMessageContent,
              createdAt,
            });

            const ticket = await processIssuesChunkTx(generatedConversationId, channel, resolvedReporterId, initialMessageId, workspaceId, createdAt, initialTicketMessageSenderId, rootMessageContent, initialMessageMd, project, issue, this, summary, description, fallbackUserId, assignee, resolvedAssigneeId, board, stageMatch, externalSourceId);

            ticketId = ticket.id;
            conversationId = generatedConversationId;
            this.cacheTicketRecord(
              {
                id: ticket.id,
                conversationId: generatedConversationId,
                xyneId: ticket.xyneId,
                title: ticket.title,
                description: UnreadableString.make(description),
	                createdBy: ticket.createdBy,
	                assignedTo: ticket.assignedTo,
	                workspaceId,
	              },
	              issue.id,
	              issue.key,
	            );
            this.cacheExternalMapping(issue.id, ticket.id, ExternalEntityType.TICKET);
            this.cacheExternalMapping(
              this.buildIssueRootMessageExternalId(issue.id),
              initialMessageId,
              ExternalEntityType.MESSAGE,
            );

            const createdTicketId = ticket.id;
            const allTagNames: string[] = [];

            if (Array.isArray(issue.fields.labels)) {
              allTagNames.push(...(issue.fields.labels as string[]).filter(Boolean));
            }

            for (const sprintFieldId of sprintFieldIds) {
              const sprintValue = issue.fields[sprintFieldId];
              if (sprintValue == null) continue;
              const sprintNames = extractMeaningfulJiraCustomFieldValues(sprintValue);
              allTagNames.push(...sprintNames);
            }

            const uniqueTagNames = [...new Set(allTagNames.filter(Boolean))];
            if (uniqueTagNames.length > 0) {
              await db.ticketTag.createMany({
                data: uniqueTagNames.map(name => ({
                  ticketId: createdTicketId,
                  name,
                  workspaceId,
                })),
                skipDuplicates: true,
              });
              await dualWriteTicketTags(createdTicketId, uniqueTagNames);
            }

            importedTickets += 1;
            this.queueTicketVespaJob(ticket.id, resolvedReporterId);

	            if (initialMessageIdForTicket) {
	              this.queueMessageVespaJobs([
	                {
	                  messageId: initialMessageIdForTicket,
	                  userId: initialTicketMessageSenderId,
	                },
	              ]);
	            }

          } else {
            skippedTickets += 1;

            try {
              const existingConversationId = conversationId || null;
              const conversation = existingConversationId
                ? await db.conversation.findUnique({
                    where: { conversationId: existingConversationId },
                    select: { initialMessageId: true, createdBy: true },
                  })
                : null;

              const updates: Array<Promise<unknown>> = [];
              let ticketTouched = false;
              let initialMessageTouched = false;

              if (ticketId) {
                // description (encrypted) is read as stored (DEK passthrough) and compared by the
                // encryption service below; the other fields are plain.
                const currentTicket = await runWithDekPassthrough(async () => await db.ticket.findUnique({
                  where: { id: ticketId },
                  select: {
                    id: true,
                    conversationId: true,
                    createdBy: true,
                    title: true,
                    description: true,
                    stageName: true,
                    statusV2: true,
                    priority: true,
                    assignedTo: true,
                    eta: true,
                    ticketType: true,
                    createdAt: true,
                    workspaceId: true,
                  },
                }));

                if (currentTicket) {
                  const desiredTicketType = mapJiraIssueTypeToTicketType(issue.fields.issuetype?.name);
                  const dueDateRaw = issue.fields.duedate;
                  const desiredEta =
                    typeof dueDateRaw === 'string' && dueDateRaw.trim()
                      ? new Date(dueDateRaw)
                      : null;

                  // Stage/status sync
		                  if (currentTicket.stageName !== mappedStage.name) {
		                    await this.ticketRepository.updateTicketStage(
		                      ticketId,
		                      mappedStage.name,
		                      fallbackUserId,
		                    );
		                    ticketTouched = true;
		                  }

                  // Basic fields sync (diff before calling update to avoid unnecessary writes)
                  const nextFields: {
                    title?: string;
                    description?: string;
                    priority?: TicketPriority;
                    eta?: Date | null;
                    ticketType?: string | null;
                  } = {};

                  if (await this.storedTextDiffers(currentTicket.title, summary, currentTicket.workspaceId)) {
                    nextFields.title = summary;
                  }
                  if (await this.storedTextDiffers(currentTicket.description, description, currentTicket.workspaceId)) {
                    nextFields.description = description;
                  }
                  if (currentTicket.priority !== mapPriority(issue.fields.priority?.name)) {
                    nextFields.priority = mapPriority(issue.fields.priority?.name);
                  }
                  if ((currentTicket.ticketType || null) !== (desiredTicketType || null)) {
                    nextFields.ticketType = desiredTicketType || null;
                  }

                  const prevEtaMs = currentTicket.eta ? currentTicket.eta.getTime() : null;
                  const nextEtaMs = desiredEta ? desiredEta.getTime() : null;
                  if (prevEtaMs !== nextEtaMs) {
                    nextFields.eta = desiredEta;
                  }

	                  if (Object.keys(nextFields).length > 0) {
	                    await this.ticketRepository.updateTicketFields(ticketId, nextFields as any, fallbackUserId);
	                    ticketTouched = true;
	                  }

                  // Assignee sync (allow unassign)
	                  const desiredAssigneeId = assignee ? resolvedAssigneeId : null;
	                  if ((currentTicket.assignedTo || null) !== (desiredAssigneeId || null)) {
	                    await this.ticketRepository.updateTicketAssignee(ticketId, desiredAssigneeId, fallbackUserId);
	                    ticketTouched = true;
	                  }

                  // createdBy correction (and keep conversation.createdBy aligned)
	                  if (currentTicket.createdBy !== resolvedReporterId) {
	                    updates.push(
	                      db.ticket.update({
	                        where: { id: ticketId },
	                        data: { createdBy: resolvedReporterId, updatedBy: fallbackUserId },
	                      }),
	                    );
	                    ticketTouched = true;
	                  }

	                  // Tags replace-set sync (labels + sprints)
	                  const allTagNames: string[] = [];
                  if (Array.isArray(issue.fields.labels)) {
                    allTagNames.push(...(issue.fields.labels as string[]).filter(Boolean));
                  }
                  for (const sprintFieldId of sprintFieldIds) {
                    const sprintValue = issue.fields[sprintFieldId];
                    if (sprintValue == null) continue;
                    const sprintNames = extractMeaningfulJiraCustomFieldValues(sprintValue);
                    allTagNames.push(...sprintNames);
	                  }
		                  const desiredTags = [...new Set(allTagNames.filter(Boolean))];
		                  await this.setTicketTagsReplaceSet(ticketId, desiredTags, fallbackUserId, currentTicket.workspaceId);
		                }
		              }

              if (conversation && existingConversationId && conversation.createdBy !== resolvedReporterId) {
                updates.push(
                  db.conversation.update({
                    where: { conversationId: existingConversationId },
                    data: { createdBy: resolvedReporterId },
                  }),
                );
              }

	              if (conversation?.initialMessageId) {
	                // The content is read as stored (DEK passthrough) and compared by the encryption service.
	                const initialMessageId = conversation.initialMessageId;
	                const currentInitialMessage = await runWithDekPassthrough(async () => await db.message.findUnique({
	                  where: { messageId: initialMessageId },
	                  select: { messageId: true, senderId: true, content: true, workspaceId: true },
	                }));
	
	                if (currentInitialMessage) {
	                  const rendered = await this.renderJiraMessageContent(
	                    rootMessageText,
	                    unresolvedUsers,
	                    rootMessageFallback,
	                    issue.key,
	                    currentInitialMessage.workspaceId,
	                    currentInitialMessage.content,
	                  );
	                  const senderChanged = currentInitialMessage.senderId !== initialTicketMessageSenderId;
	                  if (senderChanged || !rendered.unchanged) {
	                    updates.push(
	                      db.message.update({
	                        where: { messageId: initialMessageId },
	                        data: {
	                          senderId: initialTicketMessageSenderId,
	                          ...(rendered.unchanged ? {} : { content: this.storedMessageContent(rendered) }),
	                        },
	                      }),
	                    );
	                    initialMessageTouched = true;
	                  }
	                }
	              }

              if (updates.length > 0) {
                await Promise.all(updates);
              }

              if ((ticketTouched || initialMessageTouched) && existingConversationId && ticketId) {
                await this.syncConversationDerivedMd(existingConversationId, ticketId);
              }

              if (ticketId) {
                // description as stored (DEK passthrough): the cache only carries it to a sub-ticket copy.
                const refreshedTicketId = ticketId;
                const refreshed = await runWithDekPassthrough(async () => await db.ticket.findUnique({
                  where: { id: refreshedTicketId },
                  select: {
                    id: true,
                    conversationId: true,
                    xyneId: true,
                    title: true,
                    description: true,
                    createdBy: true,
                    assignedTo: true,
                    workspaceId: true,
                  },
                }));
                if (refreshed) {
                  this.cacheTicketRecord(
                    {
                      id: refreshed.id,
                      conversationId: refreshed.conversationId,
                      xyneId: refreshed.xyneId,
                      title: refreshed.title,
                      description: refreshed.description,
                      createdBy: refreshed.createdBy,
                      assignedTo: refreshed.assignedTo,
                      workspaceId: refreshed.workspaceId,
                    },
                    issue.id,
                    issue.key,
                  );
                }
              }
            } catch (error) {
              logger.warn(`${issueLogPrefix} Failed to sync createdBy/root message derived metadata`, {
                issueKey: issue.key,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }

          if (!ticketId || !conversationId) {
            const message = `Skipping issue ${issue.key}: ticket or conversation could not be resolved`;
            warnings.push(message);
            issueResult.status = 'failed';
            issueResult.failedStep = 'ticket_resolution';
            issueResult.errors.push(message);
            issueResults.push(issueResult);
            processedIssues += 1;
            await publishProgress(issue.key, 'ticket_resolution', issueResult);
            logger.error(`${issueLogPrefix} Ticket or conversation resolution failed`, {
              issueKey: issue.key,
              failedStep: issueResult.failedStep,
              status: issueResult.status,
              error: message,
            });
            continue;
          }

          try {
            await this.ensureTicketExternalMapping(externalSourceId, issue, ticketId, conversationId);
          } catch (error) {
            const message = `External ticket mapping failed for ${issue.key}: ${error instanceof Error ? error.message : 'Unknown error'}`;
            warnings.push(message);
            issueResult.status = 'partial';
            issueResult.failedStep = issueResult.failedStep || 'external_mapping';
            issueResult.errors.push(message);
            logger.error(`${issueLogPrefix} External ticket mapping failed`, {
              issueKey: issue.key,
              failedStep: issueResult.failedStep,
              status: issueResult.status,
              error: error instanceof Error ? error.message : 'Unknown error',
            });
          }

          const formEntityValuesData: Array<NewFormEntityValue & { contextId: string }> = [];

          for (const [jiraFieldId, mapping] of fieldMap.entries()) {
            const formValue = await this.formValueFor(issue, jiraFieldId, mapping.fieldType, fallbackUserId, unresolvedUsers);
            if (!formValue) continue;

            if (currentFormId) {
              formEntityValuesData.push({
                fieldType: assertFormFieldType(mapping.fieldType, mapping.fieldId),
                value: formValue.value,
                ...(formValue.text ? { text: formValue.text } : {}),
                formId: currentFormId,
                entityId: ticketId,
                entityType: FormEntityType.TICKET,
                fieldId: mapping.fieldId,
                contextId: board.id,
                workspaceId,
              });
            }
          }

          try {
            if (!existingTicket) {
              if (formEntityValuesData.length > 0) {
                await createFormEntityValues(db, formEntityValuesData, { skipDuplicates: true });

                await this.preloadExistingFormValues(
                  [ticketId],
                  [...new Set(formEntityValuesData.map(formValue => formValue.fieldId))],
                  board.id,
                );
              }
            } else {
              for (const formValue of formEntityValuesData) {
                const formValueCacheKey = this.buildFormValueCacheKey(
                  formValue.entityId,
                  formValue.fieldId,
                  formValue.contextId,
                );
                const existingValueId = this.existingFormValuesByKey.get(formValueCacheKey);

                const valueUpdate = { fieldType: formValue.fieldType, value: formValue.value, text: formValue.text };
                if (existingValueId) {
                  await updateFormEntityValue(db, existingValueId, valueUpdate);
                } else {
                  try {
                    const createdFormValue = await createFormEntityValue(db, formValue);
                    this.existingFormValuesByKey.set(formValueCacheKey, createdFormValue.id);
                  } catch (error) {
                    const isUniqueViolation =
                      typeof error === 'object' &&
                      error !== null &&
                      'code' in error &&
                      (error as { code?: string }).code === 'P2002';

                    if (!isUniqueViolation) {
                      throw error;
                    }

                    // Only its id is used: read as stored (DEK passthrough), nothing is opened.
                    const existingValue = await runWithDekPassthrough(async () => await findFormEntityValue(db, {
                      where: {
                        entityId: formValue.entityId,
                        entityType: formValue.entityType,
                        fieldId: formValue.fieldId,
                        contextId: formValue.contextId,
                      },
                    }));

                    if (!existingValue) {
                      throw error;
                    }

                    this.existingFormValuesByKey.set(formValueCacheKey, existingValue.id);
                    await updateFormEntityValue(db, existingValue.id, valueUpdate);
                  }
                }
              }
            }
          } catch (error) {
            const message = `Form field import failed for ${issue.key}: ${error instanceof Error ? error.message : 'Unknown error'}`;
            warnings.push(message);
            issueResult.status = 'partial';
            issueResult.failedStep = issueResult.failedStep || 'form_values';
            issueResult.errors.push(message);
            logger.error(`${issueLogPrefix} Form field import failed`, {
              issueKey: issue.key,
              failedStep: issueResult.failedStep,
              status: issueResult.status,
              error: error instanceof Error ? error.message : 'Unknown error',
            });
          }

          let importedCommentData:
            | {
                commentMessageMap: Map<string, string>;
                comments: JiraComment[];
              }
            | undefined;

          try {
            const commentResult = await this.importComments(externalSourceId, issue, conversationId, channel.id, fallbackUserId, unresolvedUsers, workspaceId);
            importedComments += commentResult.imported;
            skippedComments += commentResult.skipped;
            importedCommentData = {
              commentMessageMap: commentResult.commentMessageMap,
              comments: commentResult.comments,
            };
          } catch (error) {
            const message = `Comment import failed for ${issue.key}: ${error instanceof Error ? error.message : 'Unknown error'}`;
            warnings.push(message);
            issueResult.status = 'partial';
            issueResult.failedStep = issueResult.failedStep || 'comments';
            issueResult.errors.push(message);
            logger.error(`${issueLogPrefix} Comment import failed`, {
              issueKey: issue.key,
              failedStep: issueResult.failedStep,
              status: issueResult.status,
              error: error instanceof Error ? error.message : 'Unknown error',
            });
          }

          try {
	            const attachmentResult = await this.importAttachments(
	              externalSourceId,
	              issue,
	              ticketId,
	              conversationId,
	              fallbackUserId,
	              unresolvedUsers,
	              workspaceId,
	            );
            importedAttachments += attachmentResult.imported;
            skippedAttachments += attachmentResult.skipped;
          } catch (error) {
            const message = `Attachment import failed for ${issue.key}: ${error instanceof Error ? error.message : 'Unknown error'}`;
            warnings.push(message);
            issueResult.status = 'partial';
            issueResult.failedStep = issueResult.failedStep || 'attachments';
            issueResult.errors.push(message);
            logger.error(`${issueLogPrefix} Attachment import failed`, {
              issueKey: issue.key,
              failedStep: issueResult.failedStep,
              status: issueResult.status,
              error: error instanceof Error ? error.message : 'Unknown error',
            });
          }

          if (importedCommentData) {
            try {
	              const commentAttachmentResult = await this.importCommentAttachments(
	                externalSourceId,
	                issue,
	                conversationId,
	                ticketId,
	                importedCommentData.comments,
	                importedCommentData.commentMessageMap,
	                fallbackUserId,
	                unresolvedUsers,
	                workspaceId,
	              );
              importedAttachments += commentAttachmentResult.imported;
              skippedAttachments += commentAttachmentResult.skipped;
              if (commentAttachmentResult.warnings.length > 0) {
                warnings.push(...commentAttachmentResult.warnings);
                logger.warn(`${issueLogPrefix} Comment attachment mapping warnings`, {
                  issueKey: issue.key,
                  warnings: commentAttachmentResult.warnings,
                });
              }
            } catch (error) {
              const message = `Comment attachment import failed for ${issue.key}: ${error instanceof Error ? error.message : 'Unknown error'}`;
              warnings.push(message);
              issueResult.status = 'partial';
              issueResult.failedStep = issueResult.failedStep || 'comment_attachments';
              issueResult.errors.push(message);
              logger.error(`${issueLogPrefix} Comment attachment import failed`, {
                issueKey: issue.key,
                failedStep: issueResult.failedStep,
                status: issueResult.status,
                error: error instanceof Error ? error.message : 'Unknown error',
              });
            }
          }
          issueResults.push(issueResult);
          logger.info(`${issueLogPrefix} Jira issue processed`, {
            issueKey: issue.key,
            status: issueResult.status,
            failedStep: issueResult.failedStep,
            ticketAction: existingTicket ? 'reused' : 'created',
            importedTickets,
            skippedTickets,
            importedComments,
            skippedComments,
            importedAttachments,
            skippedAttachments,
            errors: issueResult.errors,
          });
          processedIssues += 1;
          await publishProgress(issue.key, 'issue_completed', issueResult);
        } catch (error) {
          const message = `Ticket import failed for ${issue.key}: ${error instanceof Error ? error.message : 'Unknown error'}`;
          warnings.push(message);
          issueResult.status = 'failed';
          issueResult.failedStep = issueResult.failedStep || 'ticket';
          issueResult.errors.push(message);
          issueResults.push(issueResult);
          processedIssues += 1;
          await publishProgress(issue.key, 'ticket', issueResult);
          logger.error(`${issueLogPrefix} Ticket import failed`, {
            issueKey: issue.key,
            failedStep: issueResult.failedStep,
            status: issueResult.status,
            error: error instanceof Error ? error.message : 'Unknown error',
          });
        }
      }
    };

    const resolvedIssueKeys = input.issueKeys && input.issueKeys.length > 0
      ? input.issueKeys
      : input.filters
        ? jiraMigrationProjectIndexService
            .filterIssues(
              await jiraMigrationProjectIndexService.getProjectIssueIndex(jiraProjectKey, input.dateFrom, workspaceId),
              input.filters,
            )
            .map(issue => issue.key)
        : undefined;

    if (resolvedIssueKeys && resolvedIssueKeys.length > 0) {
      const selectedIssues = await this.jiraClient.fetchIssuesByKeys(jiraProjectKey, resolvedIssueKeys, input.dateFrom, undefined, readOptions);
      totalIssues = selectedIssues.length;
      await ensureInitialProgress();
      const selectedIssueChunks = chunkArray(selectedIssues, config.jiraMigration.issuePageSize);
      for (const [chunkIndex, issuesChunk] of selectedIssueChunks.entries()) {
        await checkControl();
        await processIssuesChunk(issuesChunk);
        if (config.jiraMigration.batchDelayMs > 0 && chunkIndex < selectedIssueChunks.length - 1) {
          await sleep(config.jiraMigration.batchDelayMs);
        }
      }
    } else if (input.filters) {
      totalIssues = 0;
      await ensureInitialProgress();
    } else if (input.jiraBoardId) {
      let startAt = 0;
      let hasNextPage = true;
      const pageSize = config.jiraMigration.issuePageSize;

      while (hasNextPage) {
        await checkControl();
        const page = await this.jiraClient.fetchBoardIssuesPage(input.jiraBoardId, startAt, pageSize, input.dateFrom, undefined, readOptions);
        if (!initialProgressPublished) {
          totalIssues = page.total;
          await ensureInitialProgress();
        }

        await processIssuesChunk(page.issues);
        if (config.jiraMigration.batchDelayMs > 0 && page.issues.length > 0) {
          await sleep(config.jiraMigration.batchDelayMs);
        }

        startAt = page.nextStartAt;
        hasNextPage = page.hasNextPage;

        if (page.issues.length === 0) {
          break;
        }
      }
    } else {
      let nextPageToken: string | undefined;
      let hasNextPage = true;
      const pageSize = config.jiraMigration.issuePageSize;

      while (hasNextPage) {
        await checkControl();
        const page = await this.jiraClient.fetchIssuesPage(jiraProjectKey, nextPageToken, pageSize, input.dateFrom, undefined, readOptions);
        if (!initialProgressPublished) {
          totalIssues = page.total;
          await ensureInitialProgress();
        }

        await processIssuesChunk(page.issues);
        if (config.jiraMigration.batchDelayMs > 0 && page.issues.length > 0) {
          await sleep(config.jiraMigration.batchDelayMs);
        }

        nextPageToken = page.nextPageToken || undefined;
        hasNextPage = page.hasNextPage;

        if (page.issues.length === 0) {
          break;
        }
      }
    }

    await ensureInitialProgress();
    await this.flushPendingExternalMappings();
    await this.preloadRelationshipIssueTickets(externalSourceId, relationshipIssues);

    const createdSubTickets = await this.createSubTicketMappings(
      externalSourceId,
      relationshipIssues,
      fallbackUserId,
      fieldDefinitions,
      jiraProjectKey,
    );
    const linkedTickets = await this.importRelationships(
      externalSourceId,
      relationshipIssues,
      fallbackUserId,
      jiraProjectKey,
    );

    logger.info(`${buildJiraMigrationProjectLogPrefix(jiraProjectKey)} Migration completed`, {
      totalIssues,
      importedTickets,
      skippedTickets,
      importedComments,
      skippedComments,
      importedAttachments,
      skippedAttachments,
      createdBoardCustomFields: createdCount,
      reusedBoardCustomFields: reusedCount,
      warningsCount: warnings.length,
      unresolvedUsersCount: unresolvedUsers.size,
    });

    const unresolvedUsersOutputPath = config.jiraMigration.unresolvedUsersPath.trim();
    if (unresolvedUsersOutputPath) {
      try {
        await writeFile(
          unresolvedUsersOutputPath,
          JSON.stringify(Array.from(unresolvedUsers.values()), null, 2),
          'utf8',
        );
        logger.info(`${buildJiraMigrationProjectLogPrefix(jiraProjectKey)} Unresolved users written`, {
          unresolvedUsersOutputPath,
          unresolvedUsersCount: unresolvedUsers.size,
        });
      } catch (error) {
        logger.warn(`${buildJiraMigrationProjectLogPrefix(jiraProjectKey)} Failed to write unresolved users`, {
          unresolvedUsersOutputPath,
          error: (error as Error)?.message || String(error),
        });
      }
    }

    return {
      jiraProjectKey,
      externalSourceCreated,
      externalSourceId,
      importedTickets,
      skippedTickets,
      importedComments,
      skippedComments,
      importedAttachments,
      skippedAttachments,
      createdBoardCustomFields: createdCount,
      reusedBoardCustomFields: reusedCount,
      linkedTickets,
      createdSubTickets,
      unresolvedUsers: Array.from(unresolvedUsers.values()),
      issueResults,
      warnings,
    };
  }

  async resolveUsers(input: JiraMigrationResolveUsersInput): Promise<JiraMigrationResolveUsersResult> {
    const jiraProjectKey = input.jiraProjectKey.trim().toUpperCase();
    const unresolvedUsers = new Map<string, UnresolvedJiraUser>();
    const workspaceId = currentWorkspaceId();
    if (!workspaceId) throw new Error('Jira user resolution needs a workspace');
    // Only people are read here: custom fields are not needed.
    const readOptions = { workspaceId };

    const csvEmailMappings = await getCachedJiraUserEmailMappings();
    const mergedEmailMappings = {
      ...csvEmailMappings,
      ...(input.userEmailMappings || {}),
    };
    this.userResolver.setManualEmailMap(Object.keys(mergedEmailMappings).length > 0 ? mergedEmailMappings : null);
    this.userResolver.reset();

    const includeComments = input.includeComments !== false;
    const includeAttachments = input.includeAttachments !== false;
    const COMMENT_FETCH_CONCURRENCY = 8;

    const pageSize =
      typeof input.pageSize === 'number' && input.pageSize > 0
        ? input.pageSize
        : 100;
    let nextPageToken: string | null = input.nextPageToken ?? null;
    let hasNextPage = false;
    let totalIssuesScanned = 0;
    let jiraUsersSeen = 0;
    let resolvedUsers = 0;
    const resolvedUserMappingsByKey = new Map<string, {
      jiraUserKey: string;
      displayName: string | null;
      accountId: string | null;
      emailAddress: string | null;
      resolvedUserId: string;
      resolvedEmail: string | null;
    }>();
    const RESOLVED_MAPPINGS_CAP = 500;

    const page = input.jiraBoardId
      ? await this.jiraClient.fetchBoardIssuesPage(
          input.jiraBoardId,
          input.boardStartAt ?? 0,
          pageSize,
          input.dateFrom,
          undefined,
          readOptions,
        ).then(p => ({
          issues: p.issues,
          nextPageToken: null as string | null,
          hasNextPage: p.hasNextPage,
          total: p.total,
          boardNextStartAt: p.nextStartAt,
        }))
      : await this.jiraClient.fetchIssuesPage(
          jiraProjectKey,
          nextPageToken || undefined,
          pageSize,
          input.dateFrom,
          undefined,
          readOptions,
        ).then(p => ({ ...p, boardNextStartAt: null as number | null }));

    const commentsByIssueKey = new Map<string, JiraComment[]>();
    if (includeComments) {
      for (let index = 0; index < page.issues.length; index += COMMENT_FETCH_CONCURRENCY) {
        const chunk = page.issues.slice(index, index + COMMENT_FETCH_CONCURRENCY);
        const results = await Promise.all(
          chunk.map(async issue => {
            try {
              const comments = await this.jiraClient.fetchAllComments(issue.key, { workspaceId, attachmentFilenames: this.attachmentFilenames(issue) });
              return { issueKey: issue.key, comments };
            } catch (error) {
              logger.warn('[JiraMigrationResolveUsers] Failed to fetch Jira comments for issue', {
                issueKey: issue.key,
                error: (error as Error)?.message || String(error),
              });
              return { issueKey: issue.key, comments: [] as JiraComment[] };
            }
          }),
        );
        for (const result of results) {
          commentsByIssueKey.set(result.issueKey, result.comments);
        }
      }
    }

    for (const issue of page.issues) {
      totalIssuesScanned += 1;

      const reporter = issue.fields.reporter as JiraUser | undefined;
      const creator = issue.fields.creator as JiraUser | undefined;
      const assignee = issue.fields.assignee as JiraUser | undefined;

      const candidates: Array<JiraUser | undefined> = [reporter, creator, assignee];

      if (includeAttachments) {
        const attachments = (issue.fields.attachment as JiraAttachment[] | undefined) || [];
        for (const attachment of attachments) {
          candidates.push(attachment.author);
        }
      }

      if (includeComments) {
        const comments = commentsByIssueKey.get(issue.key) || [];
        for (const comment of comments) {
          candidates.push(comment.author as JiraUser | undefined);
        }
      }

      for (const user of candidates) {
        if (!user) continue;
        jiraUsersSeen += 1;
        const resolved = await this.userResolver.resolveUserOrNull(user, unresolvedUsers, issue.key);
        if (resolved) {
          resolvedUsers += 1;

          if (resolvedUserMappingsByKey.size < RESOLVED_MAPPINGS_CAP) {
            const jiraUserKey = user.accountId || user.displayName || user.emailAddress || 'unknown';
            if (!resolvedUserMappingsByKey.has(jiraUserKey)) {
              resolvedUserMappingsByKey.set(jiraUserKey, {
                jiraUserKey,
                displayName: user.displayName || null,
                accountId: user.accountId || null,
                emailAddress: user.emailAddress || null,
                resolvedUserId: resolved,
                resolvedEmail: this.userResolver.getResolvedEmailByUserId(resolved),
              });
            }
          }
        }
      }
    }

    nextPageToken = page.nextPageToken;
    hasNextPage = page.hasNextPage;

    return {
      jiraProjectKey,
      nextPageToken,
      hasNextPage,
      boardNextStartAt: page.boardNextStartAt,
      totalIssuesScanned,
      jiraUsersSeen,
      resolvedUsers,
      resolvedUserMappings: Array.from(resolvedUserMappingsByKey.values()),
      resolvedUserMappingsTruncated: resolvedUserMappingsByKey.size >= RESOLVED_MAPPINGS_CAP,
      unresolvedUsers: Array.from(unresolvedUsers.values()),
    };
  }
}

export const jiraMigrationImportService = new JiraMigrationImportService();

