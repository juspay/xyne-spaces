import { decryptField, fetchTransitServerKeys, TransitKeyring } from '@xyne/shared';
import { transitKeyStore } from '../../services/encryption/transitKeyStores';
import { installMobileTransitPlatform } from '../../services/encryption/transitPlatform';
import { Event, logger } from '../../utils/logger';
import { savedTransitServerKeys } from './transitServerKeys';

/** Swaps `msg_body` for the preview opened from `msg_body_enc`; if it cannot be opened, the generic body stays. */
export async function openEncryptedPreview(data: Record<string, string>): Promise<void> {
  const encoded = data['msg_body_enc'];
  if (!encoded) return;
  const serverKeys = savedTransitServerKeys();
  if (!serverKeys) return;
  try {
    // Headless runs skip the app's bootstrap, so install the crypto here (idempotent).
    installMobileTransitPlatform();
    const keyring = new TransitKeyring(
      await transitKeyStore.getOrCreate(),
      serverKeys,
      fetchTransitServerKeys,
    );
    const preview = await decryptField(encoded, keyring);
    if (preview) data['msg_body'] = preview;
  } catch (error) {
    logger.warn(Event.ENCRYPTION_FIELD_DECRYPT, {
      message:
        '[NotificationPreview] Encrypted preview could not be opened; keeping the generic body',
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
