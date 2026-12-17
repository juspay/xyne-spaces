import { UnreadableString, notificationPreviewTemplate } from '@xyne/spec';
import { logger } from '@/utils/logger';
import { composeSafe } from './unreadableBuilder';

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
