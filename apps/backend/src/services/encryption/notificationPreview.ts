import { UnreadableString, notificationPreviewTemplate, openForClient } from '@xyne/spec';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { getEncryptionProvider } from './provider';
import { composeSafe } from './sealedBuilder';

/**
 * A message as its notification shows it (the `notificationPreview` template), built without
 * reading the message. Undefined when it cannot be built: the notification then carries only its
 * readable text ("Sent a message"). Never throws.
 */
export async function composeNotificationPreview(
  message: { content: UnreadableString; msgType: string; hasAttachment: boolean },
  workspaceId: string,
): Promise<UnreadableString | undefined> {
  try {
    const built = await composeSafe(
      { template: notificationPreviewTemplate, inputs: { content: message.content, msgType: message.msgType, hasAttachment: message.hasAttachment } },
      { workspaceId },
    );
    return built.unchanged ? undefined : built.value;
  } catch (error) {
    logger.warn('[NotificationPreview] Preview not built; the notification goes out without it', {
      workspaceId,
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

/**
 * A notification's preview as the client of one workspace login reads it: encrypted for the
 * transit key that login registered. With client encryption off the preview is the text itself
 * and goes out as it is. Throws when it cannot be encrypted for that login; the caller then
 * sends the notification without a preview.
 */
export async function previewForLogin(preview: UnreadableString, workspaceAccessId: string): Promise<UnreadableString> {
  if (!config.enc.apiClientEncryptionEnabled) return preview;
  return UnreadableString.make(await getEncryptionProvider().notificationPreviewForLogin(workspaceAccessId, openForClient(preview)));
}
