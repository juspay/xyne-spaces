/**
 * A call's sealed transcript (python-agent transcription/sealed.py writes it): the encryption
 * service's file container (XEF1, the format of every encrypted file) under the call's transcript
 * key, its key id `transcript:<callId>`. A viewer reads it like any other encrypted file:
 * `GET /calls/:callId/sealed-transcript` streams it through the encryption service, which
 * re-encrypts each chunk from the call's key to the session's transit key, and the dashboard's
 * file interceptor decrypts it. The backend never holds the text.
 */

/** The key id a call's sealed transcript names in its container header. */
export function sealedTranscriptKeyId(callId: string): string {
  return `transcript:${callId}`;
}

export interface SealedTranscriptStats {
  entryCount: number;
  /** Numbered segments; absent on objects sealed before it existed. */
  segmentCount?: number;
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

/** The decrypted sealed transcript (the agent's JSON) as the viewer shows it; nothing it throws carries text. */
export function parseOpenedTranscript(bytes: Uint8Array): OpenedTranscript {
  let plain: { entries?: unknown; formatted?: unknown; numbered?: unknown; stats?: unknown };
  try {
    plain = JSON.parse(new TextDecoder().decode(bytes)) as typeof plain;
  } catch {
    throw new SealedTranscriptError('sealed transcript is not a transcript');
  }
  if (!plain || typeof plain !== 'object') throw new SealedTranscriptError('sealed transcript is not a transcript');
  return {
    entries: Array.isArray(plain.entries) ? (plain.entries as Array<Record<string, unknown>>) : [],
    formatted: typeof plain.formatted === 'string' ? plain.formatted : '',
    numbered: typeof plain.numbered === 'string' ? plain.numbered : '',
    stats: (plain.stats ?? {}) as SealedTranscriptStats,
  };
}
