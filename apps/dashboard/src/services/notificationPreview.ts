import { stripDlpTokens } from '@xyne/shared';
import {
  TransitKeyring,
  decryptField,
  fetchTransitServerKeys,
  isCiphertextValue,
} from '@xyne/shared';
import { getEncryptionState, isEncryptionReady } from '../machines/encryptionMachine';
import { logger } from '../utils/logger';
import { transitKeyStore } from './transitKeyStore';

/** What of a notification its shown text is built from. */
export interface NotificationText {
  message: string;
  /** The text of the message the notification is about, encrypted for this client's key of `workspaceId`. */
  preview?: string;
  workspaceId?: string;
  data?: { senderName?: string; scopeType?: string };
}

/**
 * Keyrings of workspaces other than the open one, by workspace id. A notification of any
 * workspace this device is signed in to arrives in every window, encrypted for the key pair this
 * device keeps for that workspace.
 */
const otherWorkspaceKeyrings = new Map<string, Promise<TransitKeyring>>();

function keyringOf(workspaceId: string): Promise<TransitKeyring> {
  let keyring = otherWorkspaceKeyrings.get(workspaceId);
  if (!keyring) {
    keyring = Promise.all([
      transitKeyStore.getOrCreate(workspaceId),
      fetchTransitServerKeys(),
    ]).then(([pair, serverKeys]) => new TransitKeyring(pair, serverKeys, fetchTransitServerKeys));
    otherWorkspaceKeyrings.set(workspaceId, keyring);
    keyring.catch(() => otherWorkspaceKeyrings.delete(workspaceId));
  }
  return keyring;
}

/** The preview's text; null when this client cannot open it. */
async function openPreview(
  preview: string,
  workspaceId: string | undefined,
): Promise<string | null> {
  // With client encryption off the server sends the text itself.
  if (!isCiphertextValue(preview)) return preview;
  if (!isEncryptionReady()) return null;

  const openWorkspaceKeyring = getEncryptionState().keyring;
  if (openWorkspaceKeyring) {
    try {
      return await decryptField(preview, openWorkspaceKeyring);
    } catch {
      // Not the open workspace's key: the notification is another workspace's.
    }
  }
  if (!workspaceId) return null;
  try {
    return await decryptField(preview, await keyringOf(workspaceId));
  } catch (error: unknown) {
    logger.warn('[notification] Preview could not be opened; showing the notification without it', {
      workspaceId,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * The text a notification shows: its preview when this client can open it, with the sender in
 * front outside a DM (as the server writes `message`); else `message`. Never rejects.
 */
export async function notificationMessage(notification: NotificationText): Promise<string> {
  // A notification is plain text: a hidden-value token in it shows as its placeholder.
  return stripDlpTokens(await rawNotificationMessage(notification));
}

async function rawNotificationMessage(notification: NotificationText): Promise<string> {
  if (!notification.preview) return notification.message;
  const text = await openPreview(notification.preview, notification.workspaceId);
  if (!text) return notification.message;
  const senderName = notification.data?.senderName;
  return notification.data?.scopeType !== 'DM' && senderName ? `${senderName}: ${text}` : text;
}
