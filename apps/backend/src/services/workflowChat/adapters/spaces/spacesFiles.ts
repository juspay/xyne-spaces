import type { Readable } from 'node:stream';
import { AttachmentEntityType } from '@xyne/shared';
import { normalizeStoragePath } from '@xyne/storage';
import type { PauseFormField } from '@xyne/workflow-sdk';
import { mimeAccepted } from '@xyne/workflow-sdk/common';
import type { Attachment } from '@xyne/workflow-sdk/common';
import { repositories } from '@/database/repositories';
import { readRowFacts } from '@/database/readFacts';
import { derive } from '@xyne/spec';
import { assertAttachmentAccess } from '@/services/attachmentAccessService';
import type { UploadedFileResult } from '@/services/fileUploadService';
import { storageService } from '@/services/storage';
import { workflowStorage } from '@/workflowsV2/adapters/storage';
import { recordAttachments } from '@/workflowsV2/attachmentRecords';
import type { XyneCtx } from '@/workflowsV2/types';

/** The thread's and the message box's files, for the first field of the form that takes any of them. */
export async function commandFiles(
  ctx: XyneCtx,
  from: { conversationId?: string; draftFileIds: string[] },
  fields: readonly PauseFormField[]
): Promise<Record<string, unknown>> {
  const [inThread, inComposer] = await Promise.all([
    from.conversationId
      ? repositories.messageAttachments.findByConversationId(from.conversationId)
      : [],
    repositories.messageAttachments.findByIds(from.draftFileIds),
  ]);
  const files = [
    ...inThread.filter((file) => file.entityType === AttachmentEntityType.CHAT),
    ...inComposer.filter((file) => file.entityType === AttachmentEntityType.DRAFT),
  ];
  const field = fields
    .filter((f) => f.type === 'attachment')
    .find(({ accept }) => files.some((file) => mimeAccepted(file.mimetype, accept)));
  if (!field) {
    return {};
  }
  const accepted = files.filter((file) => mimeAccepted(file.mimetype, field.accept));
  const wanted = field.multiple ? accepted : accepted.slice(0, 1);
  const copies = await Promise.all(
    wanted.map(async (file, index) => {
      const path = normalizeStoragePath(file.url);
      const access = await assertAttachmentAccess(file, ctx.userId, ctx.workspaceId);
      if (!path || !access.ok) {
        return null;
      }
      const stream = (await storageService.createReadStream(path)) as Readable;
      const { originalFilename } = await readRowFacts(
        'MessageAttachment',
        file,
        { originalFilename: { fileExtensionAsIs: derive.fileExtensionAsIs } },
        ctx.workspaceId
      );
      const extension = originalFilename?.fileExtensionAsIs;
      const name = `attachment-${index + 1}${extension ? `.${extension}` : ''}`;
      return workflowStorage.put(ctx, { name, mimeType: file.mimetype, stream });
    })
  );
  const stored = copies.filter((copy) => copy !== null);
  await recordAttachments(
    stored.map(({ handle, name, mimeType, size }) => ({
      handle,
      workspaceId: ctx.workspaceId,
      uploadedByUserId: ctx.userId,
      fileName: name,
      mimeType,
      sizeBytes: size ?? 0,
    }))
  );
  return { [field.name]: field.multiple ? stored : stored[0] };
}

export function copyForMessage(
  { workspaceId }: XyneCtx,
  files: readonly Attachment[]
): Promise<UploadedFileResult[]> {
  return Promise.all(
    files.map(async (file) => {
      const { name, mimeType } = file;
      const stream = await workflowStorage.stream(file, { workspaceId });
      const copy = await workflowStorage.put({ workspaceId }, { name, mimeType, stream });
      return {
        originalName: name,
        fileName: name,
        fileSize: copy.size ?? 0,
        mimeType,
        fileUrl: copy.handle,
      };
    })
  );
}
