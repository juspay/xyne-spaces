import type { ConversationArtifactOpenRef } from '../../../services/XyneAI/XyneAIArtifactsService';

export function attachmentDownloadUrl(refId: string): string {
  return `/xyne-ai/v2/attachments/${encodeURIComponent(refId)}/download`;
}

export function fileDownloadUrl(
  ref: Pick<ConversationArtifactOpenRef, 'service' | 'refId'>,
): string {
  return ref.service === 'SPACES'
    ? `/attachments/${encodeURIComponent(ref.refId)}/download`
    : attachmentDownloadUrl(ref.refId);
}
