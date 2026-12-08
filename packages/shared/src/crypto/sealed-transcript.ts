import { fromBase64, type TransitKeyring } from './keyring.js';
import { getTransitPlatform } from './transit-platform.js';

/**
 * A call's sealed transcript, opened in the viewer's own session (python-agent
 * transcription/sealed.py writes it; the backend and the egress proxy never open it here).
 *
 * The backend answers `POST /calls/:callId/sealed-transcript` with the object as stored and a
 * grant: the call's transcript key encrypted by the encryption service under a key only this
 * session derives (`keyring.callViewKey`, info "call-view-storage/v1" || callId). The grant is
 * `{ k, call, exp }` (base64 iv(12) || ciphertext || tag(16)); the object is
 * `{ header, iv, ciphertext }`, AES-256-GCM under `k` with the header string as AAD.
 */

export const SEALED_TRANSCRIPT_FORMAT = 'xyne.sealed-transcript.v1';

/** What `POST /calls/:callId/sealed-transcript` answers. */
export interface SealedTranscriptGrant {
  callId: string;
  /** The agent's object, exactly as stored. */
  sealed: string;
  grant: string;
  keyVersion: number;
}

export interface SealedTranscriptStats {
  entryCount: number;
  speakerCount: number;
  charCount: number;
  durationSeconds: number;
  firstTimestamp: number | null;
  lastTimestamp: number | null;
}

export interface OpenedTranscript {
  entries: Array<Record<string, unknown>>;
  /** `[mm:ss] Speaker: text` lines (the backend's formatTranscript). */
  formatted: string;
  /** `[n] [mm:ss] Speaker: text` lines, the numbering the AI summary cites. */
  numbered: string;
  stats: SealedTranscriptStats;
}

export class SealedTranscriptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SealedTranscriptError';
  }
}

const IV_LENGTH = 12;
const TAG_LENGTH = 16;

async function openAesGcm(key: Awaited<ReturnType<TransitKeyring['callViewKey']>>, combined: Uint8Array<ArrayBuffer>, aad?: Uint8Array<ArrayBuffer>) {
  if (combined.length < IV_LENGTH + TAG_LENGTH) throw new SealedTranscriptError('ciphertext too short');
  return getTransitPlatform().crypto.decrypt(key, combined.slice(0, IV_LENGTH), combined.slice(IV_LENGTH), aad);
}

/**
 * Clock skew allowed between the encryption service (which sets a grant's `exp`) and the
 * viewer's browser, as the transcription agent allows: a browser clock somewhat fast still opens
 * a fresh grant.
 */
const GRANT_CLOCK_SKEW_MS = 30_000;

/**
 * The transcript in `answer`, opened with this session's keyring. Refuses a grant for another
 * call or past its expiry, and an object for another call; a wrong key or any tampering fails
 * AES-GCM. Nothing it throws carries transcript text.
 */
export async function openSealedTranscript(
  keyring: Pick<TransitKeyring, 'callViewKey'>,
  answer: SealedTranscriptGrant,
  now: () => number = Date.now,
): Promise<OpenedTranscript> {
  const grantKey = await keyring.callViewKey(answer.keyVersion, answer.callId);
  let grant: { k?: unknown; call?: unknown; exp?: unknown };
  try {
    grant = JSON.parse(new TextDecoder().decode(await openAesGcm(grantKey, fromBase64(answer.grant))));
  } catch {
    throw new SealedTranscriptError('grant does not open with this session key');
  }
  if (grant.call !== answer.callId) throw new SealedTranscriptError('grant is for another call');
  if (typeof grant.exp !== 'number' || grant.exp + GRANT_CLOCK_SKEW_MS <= now()) throw new SealedTranscriptError('grant has expired');
  if (typeof grant.k !== 'string') throw new SealedTranscriptError('grant has no key');
  const raw = fromBase64(grant.k);
  if (raw.length !== 32) throw new SealedTranscriptError('grant key is not 32 bytes');
  const key = await getTransitPlatform().crypto.importRawKey(raw);
  raw.fill(0);

  let envelope: { header: string; iv: string; ciphertext: string };
  let header: { format?: unknown; callId?: unknown; stats?: SealedTranscriptStats };
  try {
    envelope = JSON.parse(answer.sealed);
    header = JSON.parse(envelope.header);
  } catch {
    throw new SealedTranscriptError('not a sealed transcript');
  }
  if (header.format !== SEALED_TRANSCRIPT_FORMAT) throw new SealedTranscriptError('unknown sealed transcript format');
  if (header.callId !== answer.callId) throw new SealedTranscriptError('sealed transcript is for another call');
  const iv = fromBase64(envelope.iv);
  if (iv.length !== IV_LENGTH) throw new SealedTranscriptError('sealed transcript is truncated');
  const ciphertext = fromBase64(envelope.ciphertext);
  const combined = new Uint8Array(iv.length + ciphertext.length);
  combined.set(iv, 0);
  combined.set(ciphertext, iv.length);
  let plain: { entries?: unknown; formatted?: unknown; numbered?: unknown };
  try {
    plain = JSON.parse(new TextDecoder().decode(await openAesGcm(key, combined, new TextEncoder().encode(envelope.header))));
  } catch {
    throw new SealedTranscriptError("sealed transcript does not open with this call's key");
  }
  return {
    entries: Array.isArray(plain.entries) ? (plain.entries as Array<Record<string, unknown>>) : [],
    formatted: typeof plain.formatted === 'string' ? plain.formatted : '',
    numbered: typeof plain.numbered === 'string' ? plain.numbered : '',
    stats: header.stats as SealedTranscriptStats,
  };
}
