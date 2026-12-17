import type { AttachmentRef } from '../machines/attachmentViewerMachine';
import type { PanelFile } from '../components/SharedWorkspacePanel/SharedWorkspacePanel.types';

const MEDIA_NAME = /\.(heic|heif)$/i;

const isMedia = (ref: AttachmentRef): boolean =>
  ref.mimeType.startsWith('image/') ||
  ref.mimeType.startsWith('video/') ||
  MEDIA_NAME.test(ref.fileName);

export function agentFileForPanel(
  attachments: readonly AttachmentRef[],
  startIndex: number,
  conversationId: string,
): PanelFile | null {
  const ref = attachments[startIndex];
  if (!ref?.sharedByAgent || ref.conversationId !== conversationId || isMedia(ref)) return null;
  return {
    attachmentId: ref.attachmentId,
    fileName: ref.fileName,
    mimeType: ref.mimeType,
    size: ref.fileSize,
  };
}
