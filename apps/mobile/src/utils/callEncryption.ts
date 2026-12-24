import { RNE2EEManager, RNKeyProvider } from '@livekit/react-native';
import type { E2EEOptions, Room } from 'livekit-client';
import { decryptField, isCiphertextValue, type CallEncryptionCredentials } from '@xyne/shared';
import { waitForActiveKeyring } from '../services/encryption/activeKeyring';

/**
 * End-to-end encryption for calls on mobile.
 *
 * The backend hands each participant the call key in the initiate/join response
 * (never in a push). The key goes straight into LiveKit's key provider here and
 * nowhere else: never into room or participant metadata, data messages, URLs or
 * logs, since LiveKit sees all of those. Data-channel encryption is on so in-call
 * chat and control messages are covered too.
 */

const keyProviders = new WeakMap<E2EEOptions, RNKeyProvider>();
const roomKeyProviders = new WeakMap<Room, RNKeyProvider>();

/** Options for `new Room({ encryption })`. Call `attachRoomEncryption` with the created room. */
export function createRoomEncryptionOptions(): E2EEOptions {
  const keyProvider = new RNKeyProvider({ sharedKey: true });
  const options: E2EEOptions = { e2eeManager: new RNE2EEManager(keyProvider, true) };
  keyProviders.set(options, keyProvider);
  return options;
}

export function attachRoomEncryption(room: Room, options: E2EEOptions): void {
  const keyProvider = keyProviders.get(options);
  if (keyProvider) roomKeyProviders.set(room, keyProvider);
}

/** How long joining waits for the transit key when the app has just started. */
const KEYRING_TIMEOUT_MS = 10_000;

/**
 * The media key of a call. A derived key comes as is. A key from the encryption service is
 * `{"callId","key"}` encrypted for this phone's transit key, which the API client has already
 * decrypted if the keyring was ready; it is rejected unless it was issued for `roomName`, so a
 * relayed key for another call can't be swapped in (as the dashboard's openCallKey).
 */
async function openCallKey(
  credentials: CallEncryptionCredentials,
  roomName: string,
): Promise<string> {
  let issued = credentials.encryptedKey;
  if (issued === undefined) {
    if (!credentials.key) throw new Error('Call key missing');
    return credentials.key;
  }
  if (isCiphertextValue(issued)) {
    const keyring = await waitForActiveKeyring(KEYRING_TIMEOUT_MS);
    if (!keyring) throw new Error('Transit key is not ready to open the call key');
    issued = await decryptField(issued, keyring);
  }
  let payload: { callId?: unknown; key?: unknown };
  try {
    payload = JSON.parse(issued) as { callId?: unknown; key?: unknown };
  } catch {
    throw new Error('Call key was not decrypted');
  }
  if (payload.callId !== roomName) throw new Error('Call key was issued for another call');
  if (typeof payload.key !== 'string' || !payload.key) throw new Error('Call key missing');
  return payload.key;
}

/**
 * Load the call key and turn encryption on. Must complete before `room.connect`.
 * `roomName` is the call being joined (its external id).
 */
export async function applyRoomEncryption(
  room: Room,
  credentials: CallEncryptionCredentials,
  roomName: string,
): Promise<void> {
  const keyProvider = roomKeyProviders.get(room);
  if (!keyProvider) {
    throw new Error('Room was created without encryption options');
  }
  // Same string as web: both sides must run PBKDF2 over identical input to get one key.
  await keyProvider.setSharedKey(await openCallKey(credentials, roomName));
  await room.setE2EEEnabled(true);
}
