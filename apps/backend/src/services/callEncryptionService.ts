import { createPublicKey, diffieHellman, generateKeyPairSync, type KeyObject } from 'crypto';
import type { Call } from '@prisma/client';
import { CallStatus, CallType, type CallEncryptionCredentials } from '@xyne/shared';
import { config } from '@/config/env';
import type { CallEncryptionState } from '@/database/repositories/callRepository';
import { getEncryptionProvider } from '@/services/encryption';
import type { TransitCaller } from '@/services/encryption/types';
import { logger } from '@/utils/logger';

/**
 * Keys for end-to-end encrypted calls, held by the encryption service.
 *
 * Every AUDIO/VIDEO call is encrypted. All participants encrypt media frames with one shared
 * call key. The encryption service creates it, a random key per call (`generateKey`, kept
 * wrapped under the workspace's WORKSPACE_CALLS DEK), and `transformResponse` re-encrypts it to
 * each recipient: a signed-in user's session transit key, or a pinned client's key (the Xyne
 * egress recording the call). The backend only relays ciphertext it can't open, and LiveKit
 * forwards media it can't read, so the key must never be placed in anything LiveKit sees: room
 * or participant metadata, token claims, data messages, dispatch metadata or egress requests.
 *
 * A call pins SERVICE_KEY_VERSION when it is activated (or first joined). Calls pinned to the
 * retired backend-derived keys (versions 1 and up, or no version on an activated row) can't be
 * keyed any more: joining them fails loudly rather than handing out a different key.
 */

/** Pinned version meaning "keyed by the encryption service". */
export const SERVICE_KEY_VERSION = 0;

/** Transit ciphertext (`ENC:v1|tk-N|…`): what a recipient can open. */
const TRANSIT_CIPHERTEXT_PREFIX = 'ENC:v1|tk-';

type KeyedCall = Pick<Call, 'id' | 'externalId' | 'metadata' | 'status' | 'workspaceId'>;

/**
 * The access token of the signed-in user a call's E2EE key is released to: the encryption
 * service encrypts the key to the transit key registered for that session. Guests and the
 * transcription agent have none, so they are refused a key for now.
 */
const transitCallerOf = (authToken: string | undefined): TransitCaller => {
  if (!authToken) throw new Error('A call key needs a signed-in recipient');
  return { authToken };
};

export type { CallEncryptionCredentials };

// Type-only import above: the repository stamps state through this service at every
// Call creation, so this module must not need the repository at runtime.
const encryptionStateOf = (call: Pick<Call, 'metadata'>): CallEncryptionState | undefined =>
  (call.metadata as { e2ee?: CallEncryptionState } | null)?.e2ee;

const isNotYetActivated = (call: Pick<Call, 'status'>): boolean =>
  call.status === CallStatus.PENDING || call.status === CallStatus.SCHEDULED;

class CallEncryptionService {
  currentKeyVersion(): number {
    return SERVICE_KEY_VERSION;
  }

  /**
   * Encryption state for a call being created, decided once when its row is written
   * (every creator in callRepository, the automation transaction and the Zero mutator
   * call this). Rows written before this shipped have no state and run unencrypted, so
   * in-flight calls survive a deploy.
   *
   * A HEADLESS recording is encrypted only when its client says it joins encrypted
   * (`clientSupportsEncryption`: the dashboard and mobile recorders, not older builds that
   * would publish plaintext into it) and the call can be recorded encrypted, since recording
   * is all a HEADLESS call is for.
   */
  stateForNewCall(params: { callType: CallType; clientSupportsEncryption?: boolean }): CallEncryptionState | undefined {
    if (params.callType !== CallType.HEADLESS) return { enabled: true };
    return params.clientSupportsEncryption === true && this.canRecordEncryptedCalls() ? { enabled: true } : undefined;
  }

  /**
   * Whether egress can record end-to-end encrypted calls: the recording template gets a call's
   * key from the encryption service through the Xyne egress (its pinned `recording` client,
   * deployed with CALL_RECORDING_SEGMENT_ENCRYPTION), so both must be configured.
   */
  canRecordEncryptedCalls(): boolean {
    return Boolean(config.callRecording.templateUrl) && config.callRecording.segmentEncryption;
  }

  /** Same, for one call: one keyed by the retired backend-derived keys can't be recorded. */
  canRecordCall(call: Pick<Call, 'metadata'>): boolean {
    if (!this.isCallEncrypted(call)) return true;
    return this.isServiceKeyed(call) && this.canRecordEncryptedCalls();
  }

  /** An encrypted call keyed by the encryption service. */
  isServiceKeyed(call: Pick<Call, 'metadata'>): boolean {
    const state = encryptionStateOf(call);
    return state?.enabled === true && state.keyVersion === SERVICE_KEY_VERSION;
  }

  /**
   * State to write when a row becomes ACTIVE: pins the key version unless an earlier
   * activation already did. Every transition to ACTIVE goes through this.
   */
  stateAtActivation(state: CallEncryptionState | undefined): CallEncryptionState | undefined {
    if (state?.enabled !== true || state.keyVersion !== undefined) return state;
    return { ...state, keyVersion: SERVICE_KEY_VERSION };
  }

  isCallEncrypted(call: Pick<Call, 'metadata'>): boolean {
    return encryptionStateOf(call)?.enabled === true;
  }

  /**
   * Key for a join response, for the user of `authToken`. A row not activated yet (a SCHEDULED
   * call, or a PENDING one written before /initiate pinned versions) gets the version pinned now.
   * `pinKeyVersion` writes only when no version is stored and returns the stored one. It is
   * passed in because the repository imports this module.
   */
  async credentialsForJoin(
    call: KeyedCall,
    pinKeyVersion: (callId: string, keyVersion: number) => Promise<number | null>,
    authToken?: string,
  ): Promise<CallEncryptionCredentials | undefined> {
    const state = encryptionStateOf(call);
    if (state?.enabled !== true) return undefined;
    let keyVersion = state.keyVersion;
    if (keyVersion === undefined && isNotYetActivated(call)) {
      keyVersion = (await pinKeyVersion(call.id, SERVICE_KEY_VERSION)) ?? SERVICE_KEY_VERSION;
    }
    return this.credentials(call, keyVersion, authToken);
  }

  /**
   * The key of an encrypted call for the Xyne egress recording it: the service re-encrypts the
   * call key to egress's pinned `recording` client key (version `clientVersion`,
   * PROXY_RECORDING_CLIENT_KEYS) and the backend only relays the result. Egress opens it and
   * hands it to the recording template. Null for a call that isn't keyed by the service.
   */
  async recordingClientCallKey(
    call: Pick<Call, 'externalId' | 'metadata' | 'workspaceId'>,
    clientVersion: number,
  ): Promise<string | null> {
    if (!this.isServiceKeyed(call)) return null;
    const roomName = call.externalId;
    try {
      const provider = getEncryptionProvider();
      const { wrappedKey } = await provider.generateKey({ keyType: 'CALL', workspaceId: call.workspaceId, keyValue: roomName });
      const { body } = await provider.transformResponse(
        { encryptedKey: wrappedKey },
        { proxyClient: { role: 'recording', version: clientVersion } },
      );
      if (!body.encryptedKey.startsWith(TRANSIT_CIPHERTEXT_PREFIX)) throw new Error('Call key was not re-encrypted to the recording client');
      return body.encryptedKey;
    } catch (error) {
      logger.error(`[${roomName}] e2ee_key_unavailable | recipient=recording, client_version=${clientVersion}`, error);
      throw error;
    }
  }

  /** Same as credentialsForJoin, for a call whose row is being written in the same request. */
  async credentialsForState(
    call: Pick<Call, 'externalId' | 'workspaceId'>,
    state: CallEncryptionState | undefined,
    authToken: string | undefined,
  ): Promise<CallEncryptionCredentials | undefined> {
    if (state?.enabled !== true) return undefined;
    return this.credentials(call, state.keyVersion ?? SERVICE_KEY_VERSION, authToken);
  }

  /** A raw 32-byte X25519 key that isn't a small-order point (the agent's per-job dispatch claim). */
  isUsableAgentPublicKey(agentPublicKeyB64: string): boolean {
    try {
      this.agreeWithAgent(agentPublicKeyB64, generateKeyPairSync('x25519').privateKey);
      return true;
    } catch {
      return false;
    }
  }

  private agreeWithAgent(agentPublicKeyB64: string, privateKey: KeyObject): Buffer {
    const agentRaw = Buffer.from(agentPublicKeyB64, 'base64');
    if (agentRaw.length !== 32) throw new Error('agent public key must be 32 bytes (raw X25519)');
    const agentPublicKey = createPublicKey({
      key: { kty: 'OKP', crv: 'X25519', x: agentRaw.toString('base64url') },
      format: 'jwk',
    });
    const shared = diffieHellman({ privateKey, publicKey: agentPublicKey });
    if (shared.every((byte) => byte === 0)) throw new Error('agent public key is a small-order point');
    return shared;
  }

  private async credentials(
    call: Pick<Call, 'externalId' | 'workspaceId'>,
    keyVersion: number | undefined,
    authToken: string | undefined,
  ): Promise<CallEncryptionCredentials> {
    const roomName = call.externalId;
    try {
      if (keyVersion !== SERVICE_KEY_VERSION) {
        throw new Error(`Call is keyed by a retired backend-derived key (version ${keyVersion ?? 'legacy'})`);
      }
      const caller = transitCallerOf(authToken);
      const provider = getEncryptionProvider();
      const { wrappedKey } = await provider.generateKey({ keyType: 'CALL', workspaceId: call.workspaceId, keyValue: roomName });
      const { body } = await provider.transformResponse({ encryptedKey: wrappedKey }, caller);
      // transformResponse is a no-op with API client encryption off; DEK ciphertext would leave the client silent.
      if (!body.encryptedKey.startsWith(TRANSIT_CIPHERTEXT_PREFIX)) throw new Error('Call key was not re-encrypted to the recipient');
      return { encryptedKey: body.encryptedKey };
    } catch (error) {
      // An encrypted call with no usable key would leave every client in silence; fail loudly.
      logger.error(`[${roomName}] e2ee_key_unavailable | key_version=${keyVersion ?? 'legacy'}, signed_in=${Boolean(authToken)}`, error);
      throw error;
    }
  }
}

export const callEncryptionService = new CallEncryptionService();
