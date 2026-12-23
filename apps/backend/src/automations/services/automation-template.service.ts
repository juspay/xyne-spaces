import { Readable } from 'node:stream';
import { AttachmentEntityType, AttachmentUploadStatus } from '@xyne/shared';
import { derive } from '@xyne/spec';
import { readRowFacts } from '@/database/readFacts';
import { z } from 'zod';
import { db } from '@/database/client';
import { config } from '@/config/env';
import type { UploadedFileResult } from '@/services/fileUploadService';
import { getStorageService, storageService } from '@/services/storage';
import { SafeStorageService } from '@/services/storage/safeStorageService';
import { normalizeStoragePath } from '@xyne/storage';
import { logger } from '@/utils/logger';
import type { AutomationContext } from '../types/context';
import { resolveAutomationPath } from '../engine/variable-resolver';
import { tokenize } from '../util/variable-ref';
import { decodeTemplateUtf8, extractTemplatePaths, sameTemplatePaths } from '@xyne/transform';
import { transformStoredFile } from '@/services/encryption/fileTransform';
import { releaseAutomationTemplateTx } from '@/bypassAcl/transactions/automationTemplateService';

export const AUTOMATION_TEMPLATE_MAX_FILES = 10;
export const AUTOMATION_TEMPLATE_MAX_FILE_BYTES = 10 * 1024 * 1024;
export const AUTOMATION_TEMPLATE_MAX_TOTAL_BYTES = 25 * 1024 * 1024;
const AUTOMATION_TEMPLATE_GC_GRACE_MS = 24 * 60 * 60 * 1000;
const AUTOMATION_TEMPLATE_GC_BATCH_SIZE = 100;

const TEMPLATE_TYPES = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.html': 'text/html',
} as const;

export const AutomationTemplateAttachmentSchema = z.object({
  attachmentId: z.string().min(1),
  originalFilename: z.string().min(1),
  mimetype: z.enum(['text/plain', 'text/markdown', 'text/html']),
  size: z.number().int().nonnegative().max(AUTOMATION_TEMPLATE_MAX_FILE_BYTES),
  templatePaths: z.array(z.string().min(1)),
});

export type AutomationTemplateAttachment = z.infer<typeof AutomationTemplateAttachmentSchema>;

export class AutomationTemplateInputError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 409 | 413 = 400
  ) {
    super(message);
    this.name = 'AutomationTemplateInputError';
  }
}

interface StoredTemplate {
  descriptor: AutomationTemplateAttachment;
  content: string;
}

export interface PreparedAutomationTemplateFile {
  originalName: string;
  mimeType: AutomationTemplateAttachment['mimetype'];
  sourceAttachmentId: string;
  /** The rendered text (plaintext storage). */
  buffer?: Buffer;
  /** A rendered container the encryption service already sealed; stored as is, never read here. */
  stored?: Readable;
}

function extensionOf(filename: string): keyof typeof TEMPLATE_TYPES | null {
  const dot = filename.lastIndexOf('.');
  const extension = dot > 0 ? filename.slice(dot).toLowerCase() : '';
  return Object.prototype.hasOwnProperty.call(TEMPLATE_TYPES, extension)
    ? (extension as keyof typeof TEMPLATE_TYPES)
    : null;
}

function decodeUtf8(buffer: Buffer, filename: string): string {
  const content = decodeTemplateUtf8(buffer);
  if (content === null) {
    throw new AutomationTemplateInputError(`${filename} must contain valid UTF-8 text`);
  }
  return content;
}

async function removeUploadedPaths(files: Express.Multer.File[]): Promise<void> {
  await Promise.allSettled(
    files.map((file) =>
      file.path ? storageService.deleteFile(normalizeStoragePath(file.path)) : Promise.resolve()
    )
  );
}

export async function storeAutomationTemplates(params: {
  files: Express.Multer.File[];
  stepId: string;
  userId: string;
  workspaceId: string;
}): Promise<AutomationTemplateAttachment[]> {
  const { files, stepId, userId, workspaceId } = params;
  try {
    if (!stepId.trim()) throw new AutomationTemplateInputError('stepId is required');
    if (files.length === 0) throw new AutomationTemplateInputError('At least one file is required');
    if (files.length > AUTOMATION_TEMPLATE_MAX_FILES) {
      throw new AutomationTemplateInputError(
        `Maximum ${AUTOMATION_TEMPLATE_MAX_FILES} files allowed`,
        413
      );
    }
    const totalSize = files.reduce((sum, file) => sum + file.size, 0);
    if (totalSize > AUTOMATION_TEMPLATE_MAX_TOTAL_BYTES) {
      throw new AutomationTemplateInputError('Total attachment size exceeds 25MB', 413);
    }

    const prepared = await Promise.all(
      files.map(async (file) => {
        const extension = extensionOf(file.originalname);
        if (!extension)
          throw new AutomationTemplateInputError(
            `${file.originalname}: only .txt, .md, and .html are allowed`
          );
        if (!file.path) throw new Error(`${file.originalname}: uploaded storage path is missing`);
        const storagePath = normalizeStoragePath(file.path);
        // An encrypted container is read only in the encryption service (facts come back, never
        // content); a plaintext object is read here as before.
        let size: number;
        let templatePaths: string[];
        try {
          const transformed = await transformStoredFile({
            path: storagePath,
            workspaceId,
            transform: 'automationTemplatePaths',
            inputs: { maxBytes: AUTOMATION_TEMPLATE_MAX_FILE_BYTES },
            output: 'facts',
          });
          if (transformed && 'facts' in transformed && transformed.facts) {
            size = transformed.facts.size as number;
            templatePaths = transformed.facts.templatePaths as string[];
          } else {
            const buffer = await storageService.getFileBuffer(storagePath);
            if (buffer.byteLength > AUTOMATION_TEMPLATE_MAX_FILE_BYTES) {
              throw new AutomationTemplateInputError(
                'Maximum file size is 10MB',
                413
              );
            }
            size = buffer.byteLength;
            templatePaths = extractTemplatePaths(decodeUtf8(buffer, file.originalname));
          }
        } catch (error) {
          if (error instanceof AutomationTemplateInputError) throw error;
          throw new AutomationTemplateInputError(
            'Template must be UTF-8 text of at most 10MB'
          );
        }
        return {
          originalFilename: file.originalname,
          mimetype: TEMPLATE_TYPES[extension],
          size,
          storagePath,
          templatePaths,
        };
      })
    );

    const records = await db.$transaction(
      prepared.map((file) =>
        db.messageAttachment.create({
          data: {
            entityId: stepId,
            entityType: AttachmentEntityType.WORKFLOW_STEPS,
            workspaceId,
            storageProvider: config.fileStorage.provider,
            originalFilename: file.originalFilename,
            mimetype: file.mimetype,
            size: file.size,
            uploadedByUserId: userId,
            createdBy: userId,
            url: file.storagePath,
            conversationId: null,
            uploadStatus: AttachmentUploadStatus.COMPLETED,
            metadata: { automationTemplate: true, templatePaths: file.templatePaths },
          },
        })
      )
    );

    return records.map((record, index) => {
      const file = prepared[index]!;
      return {
        attachmentId: record.id,
        originalFilename: file.originalFilename,
        mimetype: file.mimetype,
        size: file.size,
        templatePaths: file.templatePaths,
      };
    });
  } catch (error) {
    await removeUploadedPaths(files);
    throw error;
  }
}

async function loadTemplateRecord(params: {
  descriptor: AutomationTemplateAttachment;
  workspaceId: string;
}) {
  const { descriptor, workspaceId } = params;
  const record = await db.messageAttachment.findFirst({
    where: {
      id: descriptor.attachmentId,
      workspaceId,
      entityType: AttachmentEntityType.WORKFLOW_STEPS,
      isDeleted: false,
    },
  });
  const metadata = record?.metadata as { automationTemplate?: unknown } | null;
  if (!record || metadata?.automationTemplate !== true) {
    throw new Error(`Automation template ${descriptor.attachmentId} was not found`);
  }
  // The stored filename is sealed: its extension comes as a fact, and the messages and the
  // descriptor use the name the step's config already holds.
  const facts = await readRowFacts(
    'MessageAttachment',
    record,
    { originalFilename: { fileExtension: derive.fileExtension } },
    workspaceId
  );
  const storedExtension = facts.originalFilename?.fileExtension;
  const extension = storedExtension ? extensionOf(`template.${storedExtension}`) : null;
  if (!extension || TEMPLATE_TYPES[extension] !== record.mimetype) {
    throw new Error(`Automation template ${descriptor.attachmentId} has an invalid file type`);
  }
  return { record, mimetype: TEMPLATE_TYPES[extension], storagePath: normalizeStoragePath(record.url) };
}

export async function readAutomationTemplate(params: {
  descriptor: AutomationTemplateAttachment;
  workspaceId: string;
}): Promise<StoredTemplate> {
  const { descriptor } = params;
  const { record, mimetype, storagePath } = await loadTemplateRecord(params);
  const buffer = await storageService.getFileBuffer(storagePath);
  if (buffer.byteLength > AUTOMATION_TEMPLATE_MAX_FILE_BYTES) {
    throw new Error(`${descriptor.originalFilename}: maximum file size is 10MB`);
  }
  const content = decodeUtf8(buffer, descriptor.originalFilename);
  const actualPaths = extractTemplatePaths(content);
  if (!sameTemplatePaths(actualPaths, descriptor.templatePaths)) {
    throw new Error(
      `${descriptor.originalFilename}: template variables changed; reopen and save the file`
    );
  }
  return {
    descriptor: {
      attachmentId: record.id,
      originalFilename: descriptor.originalFilename,
      mimetype,
      size: buffer.byteLength,
      templatePaths: actualPaths,
    },
    content,
  };
}

/** A value as JSON for the render transform: a Date as stringifyTemplateValue prints it, nothing as null. */
function templateValueForTransform(value: unknown): unknown {
  if (value === undefined) return null;
  return value instanceof Date ? String(value) : value;
}

function stringifyTemplateValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object' && !(value instanceof Date)) {
    return JSON.stringify(value, null, 2);
  }
  return typeof value === 'string' ? value : String(value);
}

export function renderAutomationTemplate(content: string, context: AutomationContext): string {
  return tokenize(content)
    .map((token) =>
      token.kind === 'literal'
        ? token.text
        : stringifyTemplateValue(resolveAutomationPath(context, token.path))
    )
    .join('');
}

export async function prepareRenderedAutomationFiles(params: {
  attachments: AutomationTemplateAttachment[];
  context: AutomationContext;
}): Promise<PreparedAutomationTemplateFile[]> {
  const { attachments, context } = params;
  const workspaceId = context.automation.workspaceId;
  const prepared = await Promise.all(
    attachments.map(async (descriptor): Promise<PreparedAutomationTemplateFile | null> => {
      const { record, mimetype, storagePath } = await loadTemplateRecord({ descriptor, workspaceId });
      // An encrypted template is rendered only in the encryption service: the output comes back
      // already sealed under the workspace's key, to be stored as is.
      // As resolved, not stringified: a sealed value (ENC:…) stays a string of its own, for the
      // encryption service to open; the transformer stringifies each value.
      const values: Record<string, unknown> = {};
      for (const path of descriptor.templatePaths) {
        values[path] = templateValueForTransform(resolveAutomationPath(context, path));
      }
      const transformed = await transformStoredFile({
        path: storagePath,
        workspaceId,
        transform: 'automationTemplateRender',
        inputs: {
          maxBytes: AUTOMATION_TEMPLATE_MAX_FILE_BYTES,
          expectedPaths: descriptor.templatePaths,
          values,
        },
        output: 'stored',
      });
      if (!transformed || !('file' in transformed)) return null;
      return {
        originalName: descriptor.originalFilename,
        mimeType: mimetype,
        sourceAttachmentId: record.id,
        stored: transformed.file,
      };
    })
  );

  const rendered: PreparedAutomationTemplateFile[] = [];
  for (const [index, encrypted] of prepared.entries()) {
    if (encrypted) {
      rendered.push(encrypted);
      continue;
    }
    const file = await readAutomationTemplate({ descriptor: attachments[index]!, workspaceId });
    const buffer = Buffer.from(renderAutomationTemplate(file.content, context), 'utf8');
    if (buffer.byteLength > AUTOMATION_TEMPLATE_MAX_FILE_BYTES) {
      throw new Error(`${file.descriptor.originalFilename}: rendered file exceeds 10MB`);
    }
    rendered.push({
      originalName: file.descriptor.originalFilename,
      mimeType: file.descriptor.mimetype,
      sourceAttachmentId: file.descriptor.attachmentId,
      buffer,
    });
  }
  // Sealed outputs have no size yet: they are checked against both limits once stored.
  const totalSize = rendered.reduce((sum, file) => sum + (file.buffer?.byteLength ?? 0), 0);
  if (totalSize > AUTOMATION_TEMPLATE_MAX_TOTAL_BYTES) {
    throw new Error('Rendered attachments exceed the 25MB total limit');
  }
  return rendered;
}

export async function createAutomationDeliveryFiles(params: {
  files: PreparedAutomationTemplateFile[];
  automationId: string;
}): Promise<UploadedFileResult[]> {
  const results = await Promise.allSettled(
    params.files.map(async (file): Promise<UploadedFileResult> => {
      const uploadOptions = {
        filename: file.originalName,
        contentType: file.mimeType,
        scopeType: 'AUTOMATION_DELIVERY',
        scopeId: params.automationId,
        metadata: { sourceAttachmentId: file.sourceAttachmentId },
      };
      let upload;
      if (file.stored) {
        const storage = getStorageService();
        if (!(storage instanceof SafeStorageService)) {
          throw new Error('A sealed rendered file needs encrypted storage to be stored');
        }
        upload = await storage.storeContainer(file.stored, uploadOptions);
        if (upload.size > AUTOMATION_TEMPLATE_MAX_FILE_BYTES) {
          await storageService.deleteFile(upload.path).catch(() => undefined);
          throw new Error('Rendered file exceeds 10MB');
        }
      } else {
        const buffer = file.buffer ?? Buffer.alloc(0);
        upload =
          buffer.byteLength === 0
            ? await storageService.uploadStream(Readable.from(buffer), uploadOptions)
            : await storageService.uploadFile(buffer, uploadOptions);
      }
      return {
        originalName: file.originalName,
        fileName: file.originalName,
        fileSize: upload.size,
        mimeType: file.mimeType,
        fileUrl: upload.path,
        metadata: {
          automationTemplateSourceId: file.sourceAttachmentId,
          rendered: true,
        },
      };
    })
  );
  const failed = results.find(
    (result): result is PromiseRejectedResult => result.status === 'rejected'
  );
  if (failed) {
    await Promise.allSettled(
      results.flatMap((result) =>
        result.status === 'fulfilled' ? [storageService.deleteFile(result.value.fileUrl)] : []
      )
    );
    throw failed.reason;
  }
  return results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
}

export async function removeUnclaimedAutomationDeliveryFiles(
  files: UploadedFileResult[]
): Promise<void> {
  await Promise.all(
    files.map(async (file) => {
      try {
        const references = await db.messageAttachment.count({ where: { url: file.fileUrl } });
        if (references === 0) await storageService.deleteFile(file.fileUrl);
      } catch (error) {
        logger.error('[automations] failed to inspect a delivery file before cleanup', {
          fileUrl: file.fileUrl,
          error,
        });
      }
    })
  );
}

export function collectTemplateAttachmentIds(value: unknown, ids = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    value.forEach((entry) => collectTemplateAttachmentIds(entry, ids));
    return ids;
  }
  if (!value || typeof value !== 'object') return ids;
  const record = value as Record<string, unknown>;
  if (
    typeof record.attachmentId === 'string' &&
    typeof record.originalFilename === 'string' &&
    Array.isArray(record.templatePaths)
  ) {
    ids.add(record.attachmentId);
  }
  Object.values(record).forEach((entry) => collectTemplateAttachmentIds(entry, ids));
  return ids;
}

export async function releaseAutomationTemplate(params: {
  attachmentId: string;
  workspaceId: string;
}): Promise<boolean> {
  return releaseAutomationTemplateTx(params);
}

export async function cleanupUnreferencedAutomationTemplates(): Promise<number> {
  let removed = 0;
  let cursor: string | undefined;
  let hasMore = true;
  while (hasMore) {
    const candidates = await db.messageAttachment.findMany({
      where: {
        ...(cursor ? { id: { gt: cursor } } : {}),
        entityType: AttachmentEntityType.WORKFLOW_STEPS,
        isDeleted: false,
        createdAt: { lt: new Date(Date.now() - AUTOMATION_TEMPLATE_GC_GRACE_MS) },
        metadata: { path: ['automationTemplate'], equals: true },
      },
      select: { id: true, workspaceId: true },
      orderBy: { id: 'asc' },
      take: AUTOMATION_TEMPLATE_GC_BATCH_SIZE,
    });
    if (candidates.length === 0) break;
    cursor = candidates[candidates.length - 1]?.id;

    const results = await Promise.allSettled(
      candidates.map((candidate) =>
        releaseAutomationTemplate({
          attachmentId: candidate.id,
          workspaceId: candidate.workspaceId,
        })
      )
    );
    results.forEach((result) => {
      if (result.status === 'fulfilled' && result.value) removed += 1;
      if (result.status === 'rejected') {
        logger.error('[automations] failed to clean up an unreferenced template', result.reason);
      }
    });
    hasMore = candidates.length === AUTOMATION_TEMPLATE_GC_BATCH_SIZE;
    if (!cursor) {
      logger.warn('[automations] Template cleanup stopped because its cursor was unavailable');
      break;
    }
  }
  return removed;
}
