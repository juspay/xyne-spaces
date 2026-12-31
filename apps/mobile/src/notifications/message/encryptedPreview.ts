import { decryptField, isCiphertextValue } from '@xyne/shared';
import { savedKeyring } from '@/src/services/encryption/savedKeyring';
import { Event, logger } from '@/src/utils/logger';

/**
 * Puts the message text a push carries encrypted for this device (`msg_body_enc`) in place of its
 * `msg_body`, as the dashboard does. A preview that cannot be opened leaves the body as it is.
 * Never rejects.
 */
export async function openEncryptedPreview(data: Record<string, string>): Promise<void> {
  const preview = data['msg_body_enc'];
  if (!preview) return;
  // With client encryption off the server sends the text itself.
  if (!isCiphertextValue(preview)) {
    data['msg_body'] = preview;
    return;
  }
  const workspaceId = data['workspaceId'];
  if (!workspaceId) return;
  try {
    const keyring = await savedKeyring(workspaceId);
    const text = keyring && (await decryptField(preview, keyring));
    if (text) data['msg_body'] = text;
  } catch (error) {
    logger.warn(Event.ENCRYPTION_FIELD_DECRYPT, {
      message: '[notification] Preview could not be opened; showing the notification without it',
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
