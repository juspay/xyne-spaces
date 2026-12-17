import type { TransitServerKeys } from './keyring.js';
import { getTransitPlatform, type TransitResponse } from './transit-platform.js';

/**
 * Which workspaces a table's fields are encrypted at rest for:
 * `'all'` = every workspace, `string[]` = only rows owned by those workspaces (`[]` = never).
 * `null` is accepted for wire compatibility and means the same as `[]`.
 * Encryption-side only: decryption is driven by the `ENC:` prefix on the value,
 * so narrowing the scope leaves already-encrypted rows readable.
 */
export type EncryptedWorkspaceScope = 'all' | string[] | null;

/** Per-table encrypted-fields config, as served by the backend's /transit/config. */
export interface EncryptedTableConfig {
  /**
   * What is encrypted: a column's name (the column whole), or a path to the strings inside a Json
   * or text[] column (`actions[].label`, `tags[]`), whose first name is the column.
   */
  fields: string[];
  workspaceIds: EncryptedWorkspaceScope;
}

export interface EncryptionConfig {
  encryptedFields: Record<string, EncryptedTableConfig>;
  clientEncryptionEnabled: boolean;
  apiClientEncryptionEnabled: boolean;
  /** Plaintext bytes per chunk of a file uploaded as a transit container (file-container). */
  fileChunkSize: number;
}

/** A transit or manifest request the server answered with a non-2xx status (0: no answer at all). */
export class TransitHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'TransitHttpError';
  }
}

export async function fetchEncryptionConfig(): Promise<EncryptionConfig> {
  const response = await getTransitPlatform().http.request('/transit/config');
  if (!response.ok) {
    throw new TransitHttpError(
      `Encryption configuration request failed with status ${response.status}`,
      response.status,
    );
  }
  const data = (await response.json()) as Partial<EncryptionConfig>;
  return {
    encryptedFields: data.encryptedFields ?? {},
    clientEncryptionEnabled: data.clientEncryptionEnabled ?? false,
    apiClientEncryptionEnabled: data.apiClientEncryptionEnabled ?? false,
    fileChunkSize: data.fileChunkSize ?? 0,
  };
}

function parseServerKeys(data: unknown): TransitServerKeys {
  const keys = data as Partial<TransitServerKeys> | null;
  if (
    !keys ||
    !Number.isSafeInteger(keys.current) ||
    !Array.isArray(keys.keys) ||
    !keys.keys.every(k => Number.isSafeInteger(k.version) && typeof k.publicKey === 'string')
  ) {
    throw new Error('Transit server keys response is malformed');
  }
  return { current: keys.current!, keys: keys.keys };
}

/** An emailed code the member must enter before this device's key is registered. */
export interface TransitKeyChallenge {
  challengeId: string;
  /** Where the code went, masked by the server (`ch***@example.com`). */
  maskedEmail: string;
  /** Epoch ms after which the code no longer works. */
  expiresAt: number;
  /** The key the challenge is for, as the encryption service fingerprints it (`AB12-CD34`). */
  fingerprint: string;
}

export type TransitKeyRegistration =
  | { status: 'registered'; serverKeys: TransitServerKeys }
  | { status: 'verification_required'; challenge: TransitKeyChallenge };

export type TransitKeyVerification =
  | { status: 'verified'; serverKeys: TransitServerKeys }
  | { status: 'wrong_code'; attemptsLeft: number }
  | { status: 'expired' }
  | { status: 'locked' };

export type TransitKeyResend =
  | { status: 'sent'; challengeId: string; expiresAt: number }
  | { status: 'expired' }
  | { status: 'cooldown' }
  | { status: 'limit' }
  | { status: 'email_failed' };

/**
 * A 403 that is not the server asking for a code: a VPN, proxy or firewall between the device and
 * the API answers 403 too, often with an HTML page.
 */
export class TransitRegistrationBlockedError extends Error {
  constructor() {
    super('Transit key registration was refused (403) without a verification challenge');
    this.name = 'TransitRegistrationBlockedError';
  }
}

/** Registration needs a code but none could be sent now: a code a minute ago, today's limit, or the email failed. */
export class TransitKeyVerificationError extends Error {
  constructor(readonly code: 'TRANSIT_KEY_CODE_COOLDOWN' | 'TRANSIT_KEY_VERIFICATION_LIMIT' | 'TRANSIT_KEY_CODE_EMAIL_FAILED') {
    super(`Transit key verification code could not be issued (${code})`);
    this.name = 'TransitKeyVerificationError';
  }
}

/** The JSON body of an error response, or null when it has none (a proxy's HTML page). */
async function readBody(response: TransitResponse): Promise<Record<string, unknown> | null> {
  try {
    const body = await response.json();
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function parseChallenge(body: Record<string, unknown> | null): TransitKeyChallenge | null {
  if (
    body?.code !== 'TRANSIT_KEY_VERIFICATION_REQUIRED' ||
    typeof body.challengeId !== 'string' ||
    !body.challengeId ||
    typeof body.maskedEmail !== 'string' ||
    !Number.isSafeInteger(body.expiresAt) ||
    typeof body.fingerprint !== 'string'
  ) {
    return null;
  }
  return {
    challengeId: body.challengeId,
    maskedEmail: body.maskedEmail,
    expiresAt: body.expiresAt as number,
    fingerprint: body.fingerprint,
  };
}

/**
 * Registers the client's public key for the session, with its proof of possession
 * (`buildTransitKeyPop`). A key that is not already the session's (a new login, a changed key, a
 * proof that does not hold) is not registered: the encryption service emails a code and answers
 * with a challenge, which verifyTransitKey completes.
 */
export async function registerTransitKey(publicKey: string, pop?: string): Promise<TransitKeyRegistration> {
  const request: Record<string, string> = { publicKey };
  if (pop !== undefined) request.pop = pop;
  const response = await getTransitPlatform().http.request('/transit/register', { method: 'POST', body: request });
  if (response.ok) {
    return { status: 'registered', serverKeys: parseServerKeys(await response.json()) };
  }
  const body = await readBody(response);
  if (response.status === 403) {
    const challenge = parseChallenge(body);
    if (!challenge) throw new TransitRegistrationBlockedError();
    return { status: 'verification_required', challenge };
  }
  if (
    body?.code === 'TRANSIT_KEY_CODE_COOLDOWN' ||
    body?.code === 'TRANSIT_KEY_VERIFICATION_LIMIT' ||
    body?.code === 'TRANSIT_KEY_CODE_EMAIL_FAILED'
  ) {
    throw new TransitKeyVerificationError(body.code);
  }
  throw new TransitHttpError(`Transit key registration failed with status ${response.status}`, response.status);
}

/**
 * The emailed code for a challenge, sealed with the key being verified (`sealTransitKeyCode`);
 * once verified the key is registered and the server keys returned.
 */
export async function verifyTransitKey(challengeId: string, sealedCode: string): Promise<TransitKeyVerification> {
  const response = await getTransitPlatform().http.request('/transit/register/verify', {
    method: 'POST',
    body: { challengeId, sealedCode },
  });
  if (response.ok) {
    return { status: 'verified', serverKeys: parseServerKeys(await response.json()) };
  }
  const body = await readBody(response);
  if (response.status === 400 && body?.code === 'TRANSIT_KEY_CODE_INVALID' && Number.isSafeInteger(body.attemptsLeft)) {
    return { status: 'wrong_code', attemptsLeft: body.attemptsLeft as number };
  }
  if (response.status === 410 && body?.code === 'TRANSIT_KEY_CHALLENGE_EXPIRED') return { status: 'expired' };
  if (response.status === 429 && body?.code === 'TRANSIT_KEY_CHALLENGE_LOCKED') return { status: 'locked' };
  if (response.status === 403) throw new TransitRegistrationBlockedError();
  throw new TransitHttpError(`Transit key verification failed with status ${response.status}`, response.status);
}

/** A new code for a challenge. The challenge is replaced: continue with the returned id. */
export async function resendTransitKeyCode(challengeId: string): Promise<TransitKeyResend> {
  const response = await getTransitPlatform().http.request('/transit/register/resend', {
    method: 'POST',
    body: { challengeId },
  });
  const body = await readBody(response);
  if (response.ok) {
    if (typeof body?.challengeId !== 'string' || !body.challengeId || !Number.isSafeInteger(body.expiresAt)) {
      throw new Error('Transit key resend response is malformed');
    }
    return { status: 'sent', challengeId: body.challengeId, expiresAt: body.expiresAt as number };
  }
  switch (body?.code) {
    case 'TRANSIT_KEY_CHALLENGE_EXPIRED':
      return { status: 'expired' };
    case 'TRANSIT_KEY_RESEND_COOLDOWN':
      return { status: 'cooldown' };
    case 'TRANSIT_KEY_VERIFICATION_LIMIT':
      return { status: 'limit' };
    case 'TRANSIT_KEY_CODE_EMAIL_FAILED':
      return { status: 'email_failed' };
  }
  if (response.status === 403) throw new TransitRegistrationBlockedError();
  throw new TransitHttpError(`Transit key resend failed with status ${response.status}`, response.status);
}

/** The server's keys and, with the code mode on, a nonce for the proof of possession. */
export interface TransitProofInputs {
  serverKeys: TransitServerKeys;
  popNonce?: string;
}

/** Server keys plus a fresh proof nonce; fetched right before each register, as the nonce lasts minutes. */
export async function fetchTransitProofInputs(): Promise<TransitProofInputs> {
  const response = await getTransitPlatform().http.request('/transit/server-keys');
  if (!response.ok) {
    throw new TransitHttpError(
      `Transit server keys request failed with status ${response.status}`,
      response.status,
    );
  }
  const body: unknown = await response.json();
  const popNonce = (body as { popNonce?: unknown } | null)?.popNonce;
  return { serverKeys: parseServerKeys(body), ...(typeof popNonce === 'string' && { popNonce }) };
}

/** The server's current public keys, for a key id the keyring has not seen (a rotated key). */
export async function fetchTransitServerKeys(): Promise<TransitServerKeys> {
  return (await fetchTransitProofInputs()).serverKeys;
}
