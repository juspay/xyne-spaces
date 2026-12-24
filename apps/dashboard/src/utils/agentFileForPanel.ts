import type { AttachmentRef } from '../machines/attachmentViewerMachine';
import type { PanelFile } from '../components/SharedWorkspacePanel/SharedWorkspacePanel.types';

const MEDIA_TYPE = /^(image|video|audio)\//;
const MEDIA_NAME = /\.(heic|heif|mp3|m4a|wav|ogg|oga|aac|flac|opus|webm)$/i;

const isMedia = (ref: AttachmentRef): boolean =>
  MEDIA_TYPE.test(ref.mimeType) || MEDIA_NAME.test(ref.fileName);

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
    ...(ref.liveArtifact && { liveArtifact: ref.liveArtifact }),
  };
}
