import { apiInstance } from '../clients/apiClient';
import { migrationApiUrl } from '../clients/migrationApi';
import { openWhatsAppExport, stagingBatches } from './whatsappExport';

const WHATSAPP_MIGRATION_BASE_URL = migrationApiUrl('whatsapp');
const WHATSAPP_BULK_MIGRATION_BASE_URL = migrationApiUrl('whatsapp/bulk');
/** How often a preview whose chat is still being read is asked again. */
const PREVIEW_POLL_MS = 2000;

export type WhatsAppNameEmailMapping = { whatsappName: string; email: string };

export interface WhatsAppMigrationPreviewResponse {
  chatName: string | null;
  participants: string[];
  messageCount: number;
  mediaReferenceCount: number;
  mediaFilesFound: number;
  missingMediaRefs: string[];
  dateRange: { start: string; end: string } | null;
  unresolvedNames: string[];
  warnings: string[];
}

/** A staged chat's preview, or how far the server's reading of it got. */
export interface WhatsAppStagedPreview {
  status: 'reading' | 'ready' | 'failed';
  progress: { piecesRead: number; piecesTotal: number };
  preview: WhatsAppMigrationPreviewResponse | null;
  error: string | null;
}

export interface WhatsAppMigrationJobProgress {
  jobId: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  targetChannelId: string;
  chatName: string | null;
  phase:
    | 'queued'
    | 'parsing'
    | 'resolving_users'
    | 'importing_messages'
    | 'importing_media'
    | 'indexing'
    | 'completed'
    | 'failed';
  totalMessages: number | null;
  importedMessages: number;
  totalMedia: number | null;
  importedMedia: number;
  unresolvedCount: number;
  warnings: string[];
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
  errorMessage?: string;
  result?: {
    externalSourceId: string;
    externalSourceCreated: boolean;
    importedMessages: number;
    importedMedia: number;
    skippedMessages: number;
    unmatchedMediaCount: number;
  };
}

export interface WhatsAppImportSourceSummary {
  externalSourceId: string;
  displayName: string;
  channelId: string;
  chatName: string | null;
  createdAt: string;
  importedMessageCount: number;
  attachmentCount: number;
}

export interface WhatsAppPurgeImportResponse {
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

export interface WhatsAppBulkStagedFile {
  stagedFileId: string;
  originalName: string | null;
  gcsPath: string;
  size: number;
}

export interface WhatsAppBulkJob {
  stagedFileId: string;
  targetChannelId: string;
}

export interface WhatsAppBulkStartedJob extends WhatsAppBulkJob {
  jobId: string;
  originalName: string | null;
}

export type WhatsAppBulkValidationResult = WhatsAppBulkJob & {
  originalName: string | null;
} & WhatsAppStagedPreview;

/** Staging progress: files of the export uploaded so far. */
export type WhatsAppStagingProgress = { filesDone: number; filesTotal: number };

function parseCsvLine(line: string): string[] {
  const values: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') {
      if (inQuotes && line[index + 1] === '"') {
        current += '"';
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (char === ',' && !inQuotes) {
      values.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  values.push(current.trim());
  return values;
}

/** A name → email CSV (`name,email` per line, an optional header), read here rather than uploaded. */
export function parseMappingCsv(content: string): WhatsAppNameEmailMapping[] {
  return content
    .split(/\r?\n/g)
    .map(line => line.trim())
    .filter(Boolean)
    .flatMap((line, index) => {
      const [whatsappName = '', email = ''] = parseCsvLine(line);
      if (index === 0 && /name/i.test(whatsappName) && /email/i.test(email)) return [];
      return whatsappName && email ? [{ whatsappName, email: email.toLowerCase() }] : [];
    });
}

/** Mappings from both sources, one per name (the later wins). */
export function mergeMappings(...lists: WhatsAppNameEmailMapping[][]): WhatsAppNameEmailMapping[] {
  const byName = new Map<string, WhatsAppNameEmailMapping>();
  for (const mapping of lists.flat())
    byName.set(mapping.whatsappName.trim().toLowerCase(), {
      whatsappName: mapping.whatsappName.trim(),
      email: mapping.email.trim().toLowerCase(),
    });
  return [...byName.values()];
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

class WhatsAppMigrationService {
  /**
   * Opens `archive` here and stages its files (the chat, then its media in batches), each
   * encrypted by the API client under a neutral name, their names in one encrypted field.
   */
  async stageExport(
    archive: File,
    onProgress?: (progress: WhatsAppStagingProgress) => void,
  ): Promise<WhatsAppBulkStagedFile> {
    const opened = await openWhatsAppExport(archive);
    const filesTotal = 1 + opened.media.length;
    let filesDone = 0;
    let staged: WhatsAppBulkStagedFile | null = null;
    onProgress?.({ filesDone, filesTotal });
    for await (const batch of stagingBatches(archive, opened)) {
      if (staged) batch.form.append('stagedFileId', staged.stagedFileId);
      const response = await apiInstance.post<{
        success: true;
        data: { stagedFiles: WhatsAppBulkStagedFile[] };
      }>(`${WHATSAPP_BULK_MIGRATION_BASE_URL}/stage`, batch.form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      staged = response.data.data.stagedFiles[0] ?? staged;
      filesDone += batch.files;
      onProgress?.({ filesDone, filesTotal });
    }
    if (!staged) throw new Error('The export could not be staged');
    return staged;
  }

  async preview(payload: {
    stagedFileId: string;
    mappings: WhatsAppNameEmailMapping[];
  }): Promise<WhatsAppStagedPreview> {
    const response = await apiInstance.post<{ success: true; data: WhatsAppStagedPreview }>(
      `${WHATSAPP_MIGRATION_BASE_URL}/preview`,
      payload,
    );
    return response.data.data;
  }

  /** The preview once the server has read the chat, asking again while it reads. */
  async previewWhenRead(
    payload: { stagedFileId: string; mappings: WhatsAppNameEmailMapping[] },
    onReading?: (progress: WhatsAppStagedPreview['progress']) => void,
  ): Promise<WhatsAppMigrationPreviewResponse> {
    for (;;) {
      const result = await this.preview(payload);
      if (result.status === 'ready' && result.preview) return result.preview;
      if (result.status === 'failed') throw new Error(result.error || 'The chat could not be read');
      onReading?.(result.progress);
      await sleep(PREVIEW_POLL_MS);
    }
  }

  async execute(payload: {
    stagedFileId: string;
    targetChannelId: string;
    mappings: WhatsAppNameEmailMapping[];
    createMissingUsers?: boolean;
  }): Promise<{ jobId: string }> {
    const response = await apiInstance.post<{ success: true; data: { jobId: string } }>(
      `${WHATSAPP_MIGRATION_BASE_URL}/execute`,
      payload,
    );
    return response.data.data;
  }

  async getStatus(jobId: string): Promise<WhatsAppMigrationJobProgress> {
    const response = await apiInstance.get<{ success: true; data: WhatsAppMigrationJobProgress }>(
      `${WHATSAPP_MIGRATION_BASE_URL}/status/${jobId}`,
    );
    return response.data.data;
  }

  async listSources(targetChannelId: string): Promise<WhatsAppImportSourceSummary[]> {
    const response = await apiInstance.get<{ success: true; data: WhatsAppImportSourceSummary[] }>(
      `${WHATSAPP_MIGRATION_BASE_URL}/sources`,
      {
        params: { targetChannelId },
      },
    );
    return response.data.data;
  }

  async purgeImport(payload: {
    externalSourceId: string;
    targetChannelId: string;
    dryRun?: boolean;
  }): Promise<WhatsAppPurgeImportResponse> {
    const response = await apiInstance.post<{ success: true; data: WhatsAppPurgeImportResponse }>(
      `${WHATSAPP_MIGRATION_BASE_URL}/purge`,
      payload,
    );
    return response.data.data;
  }

  async previewBulkMigration(payload: {
    jobs: WhatsAppBulkJob[];
    mappings: WhatsAppNameEmailMapping[];
  }): Promise<WhatsAppBulkValidationResult[]> {
    const response = await apiInstance.post<{
      success: true;
      data: { validationResults: WhatsAppBulkValidationResult[] };
    }>(`${WHATSAPP_BULK_MIGRATION_BASE_URL}/preview`, payload);
    return response.data.data.validationResults;
  }

  /** Every job's preview once the server has read every chat, asking again while it reads. */
  async previewBulkWhenRead(
    payload: { jobs: WhatsAppBulkJob[]; mappings: WhatsAppNameEmailMapping[] },
    onReading?: (results: WhatsAppBulkValidationResult[]) => void,
  ): Promise<WhatsAppBulkValidationResult[]> {
    for (;;) {
      const results = await this.previewBulkMigration(payload);
      if (results.every(result => result.status !== 'reading')) return results;
      onReading?.(results);
      await sleep(PREVIEW_POLL_MS);
    }
  }

  async startBulkMigration(payload: {
    jobs: WhatsAppBulkJob[];
    mappings: WhatsAppNameEmailMapping[];
    createMissingUsers?: boolean;
  }): Promise<WhatsAppBulkStartedJob[]> {
    const response = await apiInstance.post<{
      success: true;
      data: { jobs: WhatsAppBulkStartedJob[] };
    }>(`${WHATSAPP_BULK_MIGRATION_BASE_URL}/start`, payload);
    return response.data.data.jobs;
  }
}

export const whatsAppMigrationService = new WhatsAppMigrationService();
