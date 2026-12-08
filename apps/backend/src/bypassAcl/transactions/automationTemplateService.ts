import { AttachmentEntityType, AttachmentUploadStatus } from '@xyne/shared';
import { AutomationTemplateInputError, collectTemplateAttachmentIds } from '@/automations/services/automation-template.service';
import { AUTOMATION_WORKFLOW_TYPE } from '@/automations/types/workflow-adapter';
import type { DbTx } from '@/database/db';

export async function claimAutomationTemplates(
  tx: DbTx,
  configValue: unknown,
  workspaceId: string
): Promise<void> {
  const attachmentIds = [...collectTemplateAttachmentIds(configValue)];
  if (attachmentIds.length === 0) return;
  const result = await tx.messageAttachment.updateMany({
    where: {
      id: { in: attachmentIds },
      workspaceId,
      entityType: AttachmentEntityType.WORKFLOW_STEPS,
      isDeleted: false,
      metadata: { path: ['automationTemplate'], equals: true },
    },
    data: { uploadStatus: AttachmentUploadStatus.COMPLETED },
  });
  if (result.count !== attachmentIds.length) {
    throw new AutomationTemplateInputError(
      'One or more file templates are no longer available. Reattach them and try again.',
      409
    );
  }
}

export async function isTemplateReferenced(
  tx: DbTx,
  attachmentId: string,
  workspaceId: string
): Promise<boolean> {
  const workflow = await tx.workflow.findFirst({
    where: {
      workspaceId,
      workflowType: AUTOMATION_WORKFLOW_TYPE,
      context: { contains: attachmentId },
    },
    select: { id: true },
  });
  return workflow !== null;
}
