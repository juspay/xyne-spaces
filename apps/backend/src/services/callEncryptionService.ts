import { createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync } from 'crypto';
import { CallStatus, CallType, type CallEncryptionCredentials } from '@xyne/shared';
import { config } from '@/config/env';
import type { CallEncryptionState } from '@/database/repositories/callRepository';
import { getEncryptionProvider } from '@/services/encryption';
import type { TransitCaller } from '@/services/encryption/types';
import { logger } from '@/utils/logger';
import type { DbCall } from '@/database/db';

/**
 * Server-managed keys for end-to-end encrypted calls.
 *
 * Every AUDIO/VIDEO call is encrypted. All participants encrypt media frames with
 * one shared call key that only the backend derives and only authenticated HTTPS
 * responses carry (initiate, join, guest join, and the transcription agent's
 * session fetch, sealed to the job's key). LiveKit forwards ciphertext it
 * cannot read, so the key must never be placed in anything LiveKit sees: room or
 * participant metadata, token claims, data messages, dispatch metadata or egress
 * requests.
 *
 * Keys are derived, never stored: HKDF(master[version], salt = room name, info =
 * 'xyne-call-e2ee:v<version>'). The master key is a ring: CALL_E2EE_MASTER_KEY is
 * the current version (CALL_E2EE_MASTER_KEY_VERSION), CALL_E2EE_PREVIOUS_MASTER_KEYS
 * keeps the versions that calls still in progress were activated with. A call pins
 * its version when it is activated (first participant_joined), not when its row is
 * written, so a scheduled or recurring call never carries a retired version.
 *
 * With CALL_E2EE_KEY_SOURCE=encryption-service, calls activate on SERVICE_KEY_VERSION
 * instead: the encryption service creates a random key per call (`generateKey`, kept wrapped
 * under the workspace's WORKSPACE_CALLS DEK) and `transformResponse` re-encrypts it to each
 * recipient's transit key, so the backend only relays ciphertext it can't open.
 */

const KEY_INFO_PREFIX = 'xyne-call-e2ee:v';
const KEY_LENGTH_BYTES = 32;
/** Activated rows written before versions existed. */
const LEGACY_KEY_VERSION = 1;
/** Pinned version meaning "keyed by the encryption service" (derived versions start at 1). */
export const SERVICE_KEY_VERSION = 0;

/** Transit ciphertext (`ENC:v1|tk-N|…`): what a recipient can open. */
const TRANSIT_CIPHERTEXT_PREFIX = 'ENC:v1|tk-';

type KeyedCall = Pick<DbCall, 'id' | 'externalId' | 'metadata' | 'status' | 'workspaceId'>;

/**
 * Whom a service-issued call key is encrypted to: a signed-in user's session key. Guests have
 * none, so they are refused one for now.
 */
type KeyRecipient = { authToken: string | undefined };

const transitCallerOf = (recipient: KeyRecipient): TransitCaller => {
  if (!recipient.authToken) throw new Error('A service-issued call key needs a signed-in recipient');
  return { authToken: recipient.authToken };
};

export type { CallEncryptionCredentials };

type KeyRing = { currentVersion: number; keys: Map<number, Buffer> };

// Type-only import above: the repository stamps state through this service at every
// Call creation, so this module must not need the repository at runtime.
const encryptionStateOf = (call: Pick<DbCall, 'metadata'>): CallEncryptionState | undefined =>
  (call.metadata as { e2ee?: CallEncryptionState } | null)?.e2ee;

const isNotYetActivated = (call: Pick<DbCall, 'status'>): boolean =>
  call.status === CallStatus.PENDING || call.status === CallStatus.SCHEDULED;

const decodeMasterKey = (value: string, label: string): Buffer => {
  const buffer = Buffer.from(value, 'base64');
  if (buffer.length !== KEY_LENGTH_BYTES) {
    throw new Error(`${label} must be 32 random bytes, base64 encoded`);
  }
  return buffer;
};

class CallEncryptionService {
  private ring: KeyRing | undefined;

  private keyRing(): KeyRing {
    if (this.ring) return this.ring;
    const { e2eeMasterKey, e2eeMasterKeyVersion, e2eePreviousMasterKeys } = config.livekit;
    const keys = new Map<number, Buffer>();
    for (const [version, value] of Object.entries(e2eePreviousMasterKeys)) {
      keys.set(Number(version), decodeMasterKey(value, `CALL_E2EE_PREVIOUS_MASTER_KEYS[${version}]`));
    }
    keys.set(e2eeMasterKeyVersion, decodeMasterKey(e2eeMasterKey, 'CALL_E2EE_MASTER_KEY'));
    this.ring = { currentVersion: e2eeMasterKeyVersion, keys };
    return this.ring;
  }

  currentKeyVersion(): number {
    if (config.livekit.e2eeKeySource === 'encryption-service') return SERVICE_KEY_VERSION;
    return this.keyRing().currentVersion;
  }

  /**
   * Encryption state for a call being created, decided once when its row is written
   * (every creator in callRepository, the automation transaction and the Zero mutator
   * call this). Rows written before this shipped have no state and run unencrypted, so
   * in-flight calls survive a deploy.
   *
   * A HEADLESS recording is encrypted only when its client says it joins encrypted
   * (`clientSupportsEncryption`: the dashboard and mobile recorders, not older builds that
   * would publish plaintext into it) and its key comes from the encryption service. Its other
   * participant, the agent, holds the key already (sealed to its job).
   */
  stateForNewCall(params: { callType: CallType; clientSupportsEncryption?: boolean }): CallEncryptionState | undefined {
    if (params.callType !== CallType.HEADLESS) return { enabled: true };
    const encryptable = config.livekit.e2eeKeySource === 'encryption-service';
    return params.clientSupportsEncryption === true && encryptable ? { enabled: true } : undefined;
  }

  /**
   * State to write when a row becomes ACTIVE: pins the current key version unless an
   * earlier activation already did. Every transition to ACTIVE goes through this.
   */
  stateAtActivation(state: CallEncryptionState | undefined): CallEncryptionState | undefined {
    if (state?.enabled !== true || state.keyVersion !== undefined) return state;
    return { ...state, keyVersion: this.currentKeyVersion() };
  }

  isCallEncrypted(call: Pick<DbCall, 'metadata'>): boolean {
    return encryptionStateOf(call)?.enabled === true;
  }

  deriveKey(roomName: string, keyVersion: number): Buffer {
    const masterKey = this.keyRing().keys.get(keyVersion);
    if (!masterKey) {
      throw new Error(`No master key for call key version ${keyVersion}; add it to CALL_E2EE_PREVIOUS_MASTER_KEYS`);
    }
    return Buffer.from(
      hkdfSync(
        'sha256',
        masterKey,
        Buffer.from(roomName, 'utf8'),
        Buffer.from(`${KEY_INFO_PREFIX}${keyVersion}`, 'utf8'),
        KEY_LENGTH_BYTES,
      ),
    );
  }

  /**
   * Key for a join response, for the user of `authToken`. A row not activated yet (a SCHEDULED call, or a
   * PENDING one written before /initiate pinned versions) has the current version pinned on it
   * now, so every participant and the later activation use one version even if the key source
   * or master key changes in between. `pinKeyVersion` writes only when no version is stored and
   * returns the stored one. It is passed in because the repository imports this module.
   */
  async credentialsForJoin(
    call: KeyedCall,
    pinKeyVersion: (callId: string, keyVersion: number) => Promise<number | null>,
    authToken?: string,
  ): Promise<CallEncryptionCredentials | undefined> {
    const keyVersion = await this.keyVersionForJoin(call, pinKeyVersion);
    return keyVersion === undefined ? undefined : this.credentials(call, keyVersion, { authToken });
  }

  /**
   * Whether the encryption service keys this call, settling it as a first join does. Only then can
   * it open the call for the split transcription pipeline: it does not know keys the backend derives.
   */
  async isServiceKeyedForJoin(
    call: KeyedCall,
    pinKeyVersion: (callId: string, keyVersion: number) => Promise<number | null>,
  ): Promise<boolean> {
    return (await this.keyVersionForJoin(call, pinKeyVersion)) === SERVICE_KEY_VERSION;
  }

  private async keyVersionForJoin(
    call: KeyedCall,
    pinKeyVersion: (callId: string, keyVersion: number) => Promise<number | null>,
  ): Promise<number | undefined> {
    const state = encryptionStateOf(call);
    if (state?.enabled !== true) return undefined;
    if (state.keyVersion !== undefined) return state.keyVersion;
    if (!isNotYetActivated(call)) return LEGACY_KEY_VERSION;
    const current = this.currentKeyVersion();
    return (await pinKeyVersion(call.id, current)) ?? current;
  }

  /** Same, for a call whose row is being written in the same request (not activated yet). */
  async credentialsForState(
    call: Pick<DbCall, 'externalId' | 'workspaceId'>,
    state: CallEncryptionState | undefined,
    authToken: string | undefined,
  ): Promise<CallEncryptionCredentials | undefined> {
    if (state?.enabled !== true) return undefined;
    return this.credentials(call, state.keyVersion ?? this.currentKeyVersion(), { authToken });
  }

  /** A raw 32-byte X25519 key that isn't a small-order point (those force an all-zero secret). */
  isUsableAgentPublicKey(agentPublicKeyB64: string): boolean {
    try {
      const raw = Buffer.from(agentPublicKeyB64, 'base64');
      if (raw.length !== 32) return false;
      const publicKey = createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: raw.toString('base64url') }, format: 'jwk' });
      const shared = diffieHellman({ privateKey: generateKeyPairSync('x25519').privateKey, publicKey });
      return shared.some((byte) => byte !== 0);
    } catch {
      return false;
    }
  }

  private async credentials(
    call: Pick<DbCall, 'externalId' | 'workspaceId'>,
    keyVersion: number,
    recipient: KeyRecipient,
  ): Promise<CallEncryptionCredentials> {
    const roomName = call.externalId;
    try {
      if (keyVersion !== SERVICE_KEY_VERSION) {
        return { key: this.deriveKey(roomName, keyVersion).toString('base64') };
      }
      const caller = transitCallerOf(recipient);
      const provider = getEncryptionProvider();
      const { wrappedKey } = await provider.generateKey({ keyType: 'CALL', workspaceId: call.workspaceId, keyValue: roomName });
      const { body } = await provider.transformResponse({ encryptedKey: wrappedKey }, caller, call.workspaceId);
      // transformResponse is a no-op with API client encryption off; DEK ciphertext would leave the client silent.
      if (!body.encryptedKey.startsWith(TRANSIT_CIPHERTEXT_PREFIX)) throw new Error('Call key was not re-encrypted to the recipient');
      return { encryptedKey: body.encryptedKey };
    } catch (error) {
      // An encrypted call with no usable key would leave every client in silence; fail loudly.
      logger.error(`[${roomName}] e2ee_key_unavailable | key_version=${keyVersion}, recipient=${recipient.authToken ? 'user' : 'none'}`, error);
      throw error;
    }
  }
}

export const callEncryptionService = new CallEncryptionService();
