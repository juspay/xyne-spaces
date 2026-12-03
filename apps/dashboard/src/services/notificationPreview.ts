import { decryptField } from '@xyne/shared';
import { getEncryptionState, isEncryptionReady } from '../machines/encryptionMachine';
import { logger, Event as LogEvent } from '../utils/logger';

/** This tab's notification preview, opened from its transit ciphertext; undefined if it cannot be. */
export async function openNotificationPreview(messageEnc: unknown): Promise<string | undefined> {
  const keyring = getEncryptionState().keyring;
  if (typeof messageEnc !== 'string' || !messageEnc || !isEncryptionReady() || !keyring) return undefined;
  try {
    return await decryptField(messageEnc, keyring);
  } catch (error) {
    logger.warn(LogEvent.ENCRYPTION_FIELD_DECRYPT, {
      message: '[NotificationPreview] Encrypted preview could not be opened; keeping the generic text',
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}
