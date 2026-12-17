import { createCipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, type KeyObject } from 'crypto';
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
/** HKDF info for the key that wraps a call key on its way to the transcription agent. */
const AGENT_SEAL_INFO = 'xyne-agent-call-key:v1';

/** A call key encrypted to one agent job's X25519 public key (all fields base64). */
export type SealedCallKey = { ephemeralPublicKey: string; nonce: string; ciphertext: string };
/** Activated rows written before versions existed. */
const LEGACY_KEY_VERSION = 1;
/** Pinned version meaning "keyed by the encryption service" (derived versions start at 1). */
export const SERVICE_KEY_VERSION = 0;

/** Transit ciphertext (`ENC:v1|tk-N|…`): what a recipient can open. */
const TRANSIT_CIPHERTEXT_PREFIX = 'ENC:v1|tk-';

type KeyedCall = Pick<DbCall, 'id' | 'externalId' | 'metadata' | 'status' | 'workspaceId'>;

/**
 * Whom a service-issued call key is encrypted to: a signed-in user's session key, or the key
 * pinned in the encryption service for the transcription agent, the voice agent (Xyne
 * Colleague) or the Meet bot (Xyne Automatic). An agent or the bot names the version it holds; the service only accepts versions ops pinned,
 * so agents can roll keys one pod at a time. Guests have neither, so they are refused one for now.
 */
type KeyRecipient =
  | { authToken: string | undefined }
  | { agentKeyVersion: number | undefined }
  | { audioKeyVersion: number | undefined }
  | { voiceAgentKeyVersion: number | undefined }
  | { meetBotKeyVersion: number | undefined };

const transitCallerOf = (recipient: KeyRecipient): TransitCaller => {
  if ('agentKeyVersion' in recipient) {
    if (recipient.agentKeyVersion === undefined) throw new Error('The agent has no transit key for a service-issued call key');
    return { proxyClient: { role: 'transcription', version: recipient.agentKeyVersion } };
  }
  if ('audioKeyVersion' in recipient) {
    if (recipient.audioKeyVersion === undefined) throw new Error('The audio pool has no transit key for a service-issued call key');
    return { proxyClient: { role: 'audio', version: recipient.audioKeyVersion } };
  }
  if ('voiceAgentKeyVersion' in recipient) {
    if (recipient.voiceAgentKeyVersion === undefined) throw new Error('The voice agent has no transit key for a service-issued call key');
    return { proxyClient: { role: 'voice-agent', version: recipient.voiceAgentKeyVersion } };
  }
  if ('meetBotKeyVersion' in recipient) {
    if (recipient.meetBotKeyVersion === undefined) throw new Error('The Meet bot has no transit key for a service-issued call key');
    return { proxyClient: { role: 'meet-bot', version: recipient.meetBotKeyVersion } };
  }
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
   * would publish plaintext into it) and the call can be recorded encrypted, since recording
   * is all a HEADLESS call is for. Its other participants hold the key already: the agent
   * (sealed to its job) and egress (the recording template, see canRecordEncryptedCalls).
   */
  stateForNewCall(params: { callType: CallType; clientSupportsEncryption?: boolean }): CallEncryptionState | undefined {
    if (params.callType !== CallType.HEADLESS) return { enabled: true };
    return params.clientSupportsEncryption === true && this.canRecordEncryptedCalls() ? { enabled: true } : undefined;
  }

  /**
   * Whether egress can record the end-to-end encrypted calls created now. The recording
   * template gets a call's key only from the encryption service, through the Xyne egress (its
   * pinned `recording` client, deployed with CALL_RECORDING_SEGMENT_ENCRYPTION): the backend
   * never hands one out. So calls must be keyed by the service and the template configured.
   */
  /**
   * The Meet bot's call (its carrier) is always end-to-end encrypted: the bot publishes the
   * meeting's audio with the call key, so LiveKit forwards ciphertext it can't read. Only the bot
   * (role `meet-bot`) and the transcription agent get the key; a bot that can't get it doesn't join.
   * The key version is pinned now, not at the first join: the bot's code writes the carrier's
   * metadata back whole, so a version pinned later could be lost to a concurrent write, and
   * the bot and the agent would then key the call differently.
   */
  stateForMeetBotCall(): CallEncryptionState {
    return { enabled: true, keyVersion: this.currentKeyVersion() };
  }

  canRecordEncryptedCalls(): boolean {
    return (
      this.hasEncryptedRecorder() &&
      config.livekit.e2eeKeySource === 'encryption-service' &&
      config.callRecording.segmentEncryption
    );
  }

  /** Same, for one call: a call keeps the key source it was activated with. */
  canRecordCall(call: Pick<DbCall, 'externalId' | 'metadata' | 'status'>): boolean {
    if (!this.isCallEncrypted(call)) return true;
    return (
      this.hasEncryptedRecorder() &&
      this.isServiceKeyed(call) &&
      config.callRecording.segmentEncryption
    );
  }

  private hasEncryptedRecorder(): boolean {
    return config.callRecording.engine === 'recorder' || Boolean(config.callRecording.templateUrl);
  }

  /** An encrypted call keyed by the encryption service (the backend never holds its key). */
  isServiceKeyed(call: Pick<DbCall, 'metadata'>): boolean {
    const state = encryptionStateOf(call);
    return state?.enabled === true && state.keyVersion === SERVICE_KEY_VERSION;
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
   * Same, for the transcription agent: a service-issued key comes back encrypted to the agent's
   * pinned key, a derived one in clear (the controller seals it to the job's one-time key).
   */
  async credentialsForAgent(
    call: KeyedCall,
    pinKeyVersion: (callId: string, keyVersion: number) => Promise<number | null>,
    agentKeyVersion: number | undefined,
  ): Promise<CallEncryptionCredentials | undefined> {
    const keyVersion = await this.keyVersionForJoin(call, pinKeyVersion);
    return keyVersion === undefined ? undefined : this.credentials(call, keyVersion, { agentKeyVersion });
  }

  /**
   * Same, for the audio pool (apps/audio-pool), which transcribes what a keyless call-receiver
   * forwards: a service-issued key comes back encrypted to its own pinned key (role `audio`), a
   * derived one in clear for the caller to seal to the pool's key.
   */
  async credentialsForAudioPool(
    call: KeyedCall,
    pinKeyVersion: (callId: string, keyVersion: number) => Promise<number | null>,
    audioKeyVersion: number | undefined,
  ): Promise<CallEncryptionCredentials | undefined> {
    const keyVersion = await this.keyVersionForJoin(call, pinKeyVersion);
    return keyVersion === undefined ? undefined : this.credentials(call, keyVersion, { audioKeyVersion });
  }

  /**
   * Same, for the voice agent (Xyne Colleague): a service-issued key comes back encrypted to its
   * own pinned key (role `voice-agent`, never the transcription agent's), a derived one in clear
   * for the caller to seal to the agent's one-time key.
   */
  async credentialsForVoiceAgent(
    call: KeyedCall,
    pinKeyVersion: (callId: string, keyVersion: number) => Promise<number | null>,
    voiceAgentKeyVersion: number | undefined,
  ): Promise<CallEncryptionCredentials | undefined> {
    const keyVersion = await this.keyVersionForJoin(call, pinKeyVersion);
    return keyVersion === undefined ? undefined : this.credentials(call, keyVersion, { voiceAgentKeyVersion });
  }

  /**
   * Same, for the Meet bot: a service-issued key comes back encrypted to the bot's own pinned
   * key (role `meet-bot`, never an agent's), a derived one in clear for the caller to seal to the
   * bot's one-time key.
   */
  async credentialsForMeetBot(
    call: KeyedCall,
    pinKeyVersion: (callId: string, keyVersion: number) => Promise<number | null>,
    meetBotKeyVersion: number | undefined,
  ): Promise<CallEncryptionCredentials | undefined> {
    const keyVersion = await this.keyVersionForJoin(call, pinKeyVersion);
    return keyVersion === undefined ? undefined : this.credentials(call, keyVersion, { meetBotKeyVersion });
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

  /**
   * The key of a call keyed by the encryption service, for the Xyne egress recording it:
   * the service re-encrypts the call key to egress's pinned `recording` client key (version
   * `clientVersion`, PROXY_RECORDING_CLIENT_KEYS), the same way the transcription agent gets
   * its key, and the backend only relays the result. Egress opens it and hands it to the
   * recording template. Null for any other call (unencrypted, or a key the backend derives).
   */
  async recordingClientCallKey(
    call: Pick<DbCall, 'externalId' | 'metadata' | 'workspaceId'>,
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

  /** Same, for a call whose row is being written in the same request (not activated yet). */
  async credentialsForState(
    call: Pick<DbCall, 'externalId' | 'workspaceId'>,
    state: CallEncryptionState | undefined,
    authToken: string | undefined,
  ): Promise<CallEncryptionCredentials | undefined> {
    if (state?.enabled !== true) return undefined;
    return this.credentials(call, state.keyVersion ?? this.currentKeyVersion(), { authToken });
  }

  /**
   * Encrypts a call key to the agent job's one-time X25519 public key, so the key
   * never crosses the in-cluster hop in clear. X25519 -> HKDF-SHA256 -> AES-256-GCM,
   * with the room name as AAD so a sealed key can't be replayed for another call.
   */
  /** A raw 32-byte X25519 key that isn't a small-order point (those force an all-zero secret). */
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

  sealKeyForAgent(roomName: string, key: string | undefined, agentPublicKeyB64: string): SealedCallKey {
    if (!key) throw new Error('Only a derived call key can be sealed for the agent');
    const ephemeral = generateKeyPairSync('x25519');
    const shared = this.agreeWithAgent(agentPublicKeyB64, ephemeral.privateKey);
    const wrapKey = Buffer.from(hkdfSync('sha256', shared, Buffer.alloc(0), Buffer.from(AGENT_SEAL_INFO, 'utf8'), 32));
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', wrapKey, nonce);
    cipher.setAAD(Buffer.from(roomName, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(key, 'utf8'), cipher.final(), cipher.getAuthTag()]);
    const ephemeralX = ephemeral.publicKey.export({ format: 'jwk' }).x as string;
    return {
      ephemeralPublicKey: Buffer.from(ephemeralX, 'base64url').toString('base64'),
      nonce: nonce.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    };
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
      const { body } = await provider.transformResponse({ encryptedKey: wrappedKey }, caller);
      // transformResponse is a no-op with API client encryption off; DEK ciphertext would leave the client silent.
      if (!body.encryptedKey.startsWith(TRANSIT_CIPHERTEXT_PREFIX)) throw new Error('Call key was not re-encrypted to the recipient');
      return { encryptedKey: body.encryptedKey };
    } catch (error) {
      // An encrypted call with no usable key would leave every client in silence; fail loudly.
      logger.error(`[${roomName}] e2ee_key_unavailable | key_version=${keyVersion}, recipient=${'agentKeyVersion' in recipient ? 'agent' : 'audioKeyVersion' in recipient ? 'audio' : 'voiceAgentKeyVersion' in recipient ? 'voice-agent' : 'meetBotKeyVersion' in recipient ? 'meet-bot' : recipient.authToken ? 'user' : 'none'}`, error);
      throw error;
    }
  }
}

export const callEncryptionService = new CallEncryptionService();
