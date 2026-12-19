// A call transcript's text forms, built from its entries: the formatted text (`[mm:ss] Speaker:
// text` lines, consecutive lines of one speaker merged), the numbered text the LLM cites
// (`[n] [mm:ss] …`), and the sealed transcript document (`{ entries, formatted, numbered, stats }`,
// as the transcription agent seals it: python-agent transcription/sealed.py). One copy for the
// backend (plaintext transcripts) and compose (sealedTranscriptDocument, a sealed one).

/** One transcript line as the transcription agent writes it. */
export interface TranscriptEntry {
  user: string;
  text: string;
  /** Seconds since 1970. */
  timestamp: number;
  participant_identity: string;
}

/** One numbered segment of a formatted transcript, for citations. */
export interface CitationSegment {
  n: number;
  timestamp: string; // "MM:SS" or "HH:MM:SS"
  speaker: string;
  speakerId?: string; // resolved participant userId (best-effort) → real avatar on the chip
  text: string;
}

/** Consecutive lines of one speaker closer than this are merged. */
export const TRANSCRIPT_CONSOLIDATION_GAP_SECONDS = 30;
export const NO_TRANSCRIPT = 'No transcript available.';

/**
 * Consolidate transcript entries by merging consecutive entries from the same speaker
 * when they occur within TRANSCRIPT_CONSOLIDATION_GAP_SECONDS of each other.
 * Speaker changes always create a new entry.
 */
export function consolidateTranscriptEntries(entries: TranscriptEntry[]): TranscriptEntry[] {
  if (entries.length === 0) return [];
  const consolidated: TranscriptEntry[] = [];
  let currentEntry: TranscriptEntry = { ...entries[0]! };
  for (let i = 1; i < entries.length; i++) {
    const entry = entries[i]!;
    const timeSinceLastEntry = entry.timestamp - currentEntry.timestamp;
    const sameUser = entry.user === currentEntry.user;
    // Merge if same speaker and within the consolidation gap
    if (sameUser && timeSinceLastEntry <= TRANSCRIPT_CONSOLIDATION_GAP_SECONDS) {
      // Append text to current entry (with space separator); keep the first entry's timestamp
      currentEntry.text = `${currentEntry.text} ${entry.text}`.trim();
    } else {
      // Different speaker or gap too large - save current and start new
      consolidated.push(currentEntry);
      currentEntry = { ...entry };
    }
  }
  consolidated.push(currentEntry);
  return consolidated;
}

export function formatTranscriptTimestamp(secondsFromStart: number): string {
  const hours = Math.floor(secondsFromStart / 3600);
  const minutes = Math.floor((secondsFromStart % 3600) / 60);
  const seconds = Math.floor(secondsFromStart % 60);
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/** `[mm:ss] Speaker: text` lines (consolidated), or NO_TRANSCRIPT for no entries. */
export function formatTranscriptText(entries: TranscriptEntry[]): string {
  if (entries.length === 0) return NO_TRANSCRIPT;
  const consolidatedEntries = consolidateTranscriptEntries(entries);
  const firstTimestamp = consolidatedEntries[0]!.timestamp;
  let formatted = '';
  for (const entry of consolidatedEntries) {
    const time = formatTranscriptTimestamp(entry.timestamp - firstTimestamp);
    const speaker = entry.user || 'Unknown';
    const text = entry.text || '';
    formatted += `[${time}] ${speaker}: ${text}\n`;
  }
  return formatted;
}

const TRANSCRIPT_TIMESTAMP_RE = /^\[(\d{1,2}:\d{2}(?::\d{2})?)\]/;

/**
 * One formatted line's timestamp, speaker and text, or null when it is not a transcript line.
 * Parsed by hand rather than by one regex, whose `\s*(.+?):\s*` backtracks polynomially.
 */
function parseTranscriptLine(line: string): [timestamp: string, speaker: string, text: string] | null {
  const stamp = TRANSCRIPT_TIMESTAMP_RE.exec(line);
  if (!stamp) return null;
  const rest = line.slice(stamp[0].length).trimStart();
  const colon = rest.indexOf(':', 1);
  if (colon < 0) return null;
  return [stamp[1]!, rest.slice(0, colon), rest.slice(colon + 1).trimStart()];
}

/**
 * Parse a formatted transcript ("[MM:SS] Speaker: text" lines) into numbered
 * segments AND produce a copy with each line prefixed by its segment number
 * (`[12] [03:24] Alice: …`) for the LLM to cite. Deterministic, so numbering for
 * the prompt and building the citation map from the SAME transcript string always
 * agree on segment ids. Non-matching lines pass through and are not numbered.
 */
export function numberTranscriptSegments(formatted: string): { numbered: string; segments: CitationSegment[] } {
  const numberedLines: string[] = [];
  const segments: CitationSegment[] = [];
  let n = 0;
  for (const rawLine of formatted.split('\n')) {
    const parsed = parseTranscriptLine(rawLine.trimEnd());
    if (!parsed) {
      numberedLines.push(rawLine);
      continue;
    }
    n += 1;
    const [timestamp, speaker, text] = parsed;
    segments.push({ n, timestamp, speaker: speaker.trim(), text: text.trim() });
    numberedLines.push(`[${n}] [${timestamp}] ${speaker}: ${text}`);
  }
  return { numbered: numberedLines.join('\n'), segments };
}

/** Counts only, as the transcription agent's stats: nothing here says what was said or by whom. */
export interface SealedTranscriptDocumentStats {
  entryCount: number;
  speakerCount: number;
  charCount: number;
  durationSeconds: number;
  firstTimestamp: number | null;
  lastTimestamp: number | null;
  segmentCount: number;
}

function transcriptStats(entries: TranscriptEntry[]): Omit<SealedTranscriptDocumentStats, 'segmentCount'> {
  const timestamps = entries.map(entry => entry.timestamp).filter(t => typeof t === 'number' && Number.isFinite(t));
  const first = timestamps.length ? Math.min(...timestamps) : null;
  const last = timestamps.length ? Math.max(...timestamps) : null;
  return {
    entryCount: entries.length,
    speakerCount: new Set(entries.map(entry => entry.user).filter(Boolean)).size,
    // Characters (code points), as the agent counts them.
    charCount: entries.reduce((sum, entry) => sum + Array.from(entry.text || '').length, 0),
    durationSeconds: first !== null && last !== null ? Math.round((last - first) * 1000) / 1000 : 0,
    firstTimestamp: first,
    lastTimestamp: last,
  };
}

/**
 * The sealed transcript document of `entries` (time order), as the transcription agent seals
 * it: `{ entries, formatted, numbered, stats }` as compact JSON. Entry texts are trimmed and an
 * entry with no text is left out.
 */
export function buildSealedTranscriptDocument(entries: TranscriptEntry[]): string {
  const kept = entries.map(entry => ({ ...entry, text: entry.text.trim() })).filter(entry => entry.text !== '');
  const stats = transcriptStats(kept);
  const formatted = kept.length ? formatTranscriptText(kept) : '';
  const { numbered, segments } = formatted ? numberTranscriptSegments(formatted) : { numbered: '', segments: [] };
  return JSON.stringify({ entries: kept, formatted, numbered, stats: { ...stats, segmentCount: segments.length } });
}
