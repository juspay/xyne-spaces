/**
 * The call transcript's text format and object name, shared with the transcription agent
 * (python-agent/transcription/formatter.py and storage.py), which formats the transcript line
 * by line during the call and stores it ready to use. The citation numbering
 * (numberTranscriptSegments) and the dashboard's parser (transcriptCache.ts) read this format:
 *
 *   [MM:SS] Speaker: text      (HH:MM:SS from an hour in), time relative to the first entry
 *
 * Consecutive entries from one speaker within 30 s of the first entry of their block are
 * merged. Both sides are checked against python-agent/checks/fixtures (transcriptFormat.test.ts).
 */

export interface TranscriptEntry {
  user: string;
  text: string;
  timestamp: number;
  participant_identity: string;
}

/** If the same speaker speaks again within this gap, the entries merge. */
const CONSOLIDATION_GAP_SECONDS = 30;

/** The agent's object for a call: `transcriptions/<room, sanitized as the agent does>[_identified].txt`. */
export function transcriptObjectPath(callId: string, identified = false): string {
  return `transcriptions/${callId.replace(/[^a-zA-Z0-9_-]/g, '_')}${identified ? '_identified' : ''}.txt`;
}

export function formatTranscriptEntries(entries: TranscriptEntry[]): string {
  if (entries.length === 0) return 'No transcript available.';
  const consolidated = consolidate(entries);
  const firstTimestamp = consolidated[0].timestamp;
  return consolidated
    .map((entry) => `[${formatTimestamp(entry.timestamp - firstTimestamp)}] ${entry.user || 'Unknown'}: ${entry.text || ''}\n`)
    .join('');
}

function consolidate(entries: TranscriptEntry[]): TranscriptEntry[] {
  const consolidated: TranscriptEntry[] = [];
  let current: TranscriptEntry = { ...entries[0] };
  for (let i = 1; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.user === current.user && entry.timestamp - current.timestamp <= CONSOLIDATION_GAP_SECONDS) {
      // Keep the block's first timestamp.
      current.text = `${current.text} ${entry.text}`.trim();
    } else {
      consolidated.push(current);
      current = { ...entry };
    }
  }
  consolidated.push(current);
  return consolidated;
}

function formatTimestamp(secondsFromStart: number): string {
  const hours = Math.floor(secondsFromStart / 3600);
  const minutes = Math.floor((secondsFromStart % 3600) / 60);
  const seconds = Math.floor(secondsFromStart % 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return hours > 0 ? `${pad(hours)}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}
