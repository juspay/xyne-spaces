import type { TransitServerKeys } from './keyring.js';
import { unavailable } from './unavailable.js';

/**
 * Which workspaces a table's fields are encrypted at rest for:
 * `'all'` = every workspace, `string[]` = only rows owned by those workspaces (`[]` = never).
 * `null` is accepted for wire compatibility and means the same as `[]`.
 */
export type EncryptedWorkspaceScope = 'all' | string[] | null;

/** Per-table encrypted-fields config. */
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
  /** Plaintext bytes per chunk of an encrypted file upload. */
  fileChunkSize: number;
}

export class TransitHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'TransitHttpError';
  }
}

/** Client encryption is off in this build, whatever the server would say. */
export async function fetchEncryptionConfig(): Promise<EncryptionConfig> {
  return {
    encryptedFields: {},
    clientEncryptionEnabled: false,
    apiClientEncryptionEnabled: false,
    fileChunkSize: 0,
  };
}

export interface TransitKeyChallenge {
  challengeId: string;
  maskedEmail: string;
  expiresAt: number;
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

export class TransitRegistrationBlockedError extends Error {
  constructor() {
    super('Transit key registration was refused (403) without a verification challenge');
    this.name = 'TransitRegistrationBlockedError';
  }
}

export class TransitKeyVerificationError extends Error {
  constructor(readonly code: 'TRANSIT_KEY_CODE_COOLDOWN' | 'TRANSIT_KEY_VERIFICATION_LIMIT' | 'TRANSIT_KEY_CODE_EMAIL_FAILED') {
    super(`Transit key verification code could not be issued (${code})`);
    this.name = 'TransitKeyVerificationError';
  }
}

export async function registerTransitKey(_publicKey: string, _pop?: string): Promise<TransitKeyRegistration> {
  return unavailable('registerTransitKey');
}

export async function verifyTransitKey(_challengeId: string, _sealedCode: string): Promise<TransitKeyVerification> {
  return unavailable('verifyTransitKey');
}

export async function resendTransitKeyCode(_challengeId: string): Promise<TransitKeyResend> {
  return unavailable('resendTransitKeyCode');
}

export interface TransitProofInputs {
  serverKeys: TransitServerKeys;
  popNonce?: string;
}

export async function fetchTransitProofInputs(): Promise<TransitProofInputs> {
  return unavailable('fetchTransitProofInputs');
}

export async function fetchTransitServerKeys(): Promise<TransitServerKeys> {
  return unavailable('fetchTransitServerKeys');
}
