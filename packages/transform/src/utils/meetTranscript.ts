/**
 * A Google Meet transcript as a call's sealed transcript object: `{ entries, formatted, numbered,
 * stats }`, the layout the transcription agent writes (python-agent transcription/sealed.py), so
 * every reader of a sealed transcript reads both the same way. The rules follow the backend's own:
 * the entries as `readMeetTranscript` reads them, the text as `transcriptService.formatTranscript`
 * and `numberTranscriptSegments` write it. Keep them in step.
 */

/** As the backend's TRANSCRIPT_CONSOLIDATION_GAP_SECONDS. */
const CONSOLIDATION_GAP_SECONDS = 30;
/** The backend's name for a speaker Meet does not name (googleMeetApi.ts `meetParticipantName`). */
const UNKNOWN_SPEAKER = 'Unknown speaker';
/** The "[MM:SS]" (or "[H:MM:SS]") that starts a formatted transcript line. */
const TIMESTAMP_RE = /^\[(\d{1,2}:\d{2}(?::\d{2})?)\]/;

export type MeetTranscriptEntry = { user: string; text: string; timestamp: number; participant_identity: string };

export type MeetTranscriptStats = {
  entryCount: number;
  speakerCount: number;
  charCount: number;
  durationSeconds: number;
  firstTimestamp: number | null;
  lastTimestamp: number | null;
  segmentCount: number;
};

export type MeetTranscript = { entries: MeetTranscriptEntry[]; formatted: string; numbered: string; stats: MeetTranscriptStats };

type MeetEntry = { participant?: unknown; text?: unknown; startTime?: unknown };

/**
 * `pages` (the `{ transcriptEntries }` answers Meet gave, one JSON string per transcript) and
 * `names` (participant resource name → display name) as the sealed transcript object. No entries:
 * `entries` empty, `formatted` and `numbered` empty.
 */
export function buildMeetTranscript(pages: readonly string[], names: Readonly<Record<string, string>>): MeetTranscript {
  const entries = entriesFromPages(pages, names);
  const formatted = entries.length === 0 ? '' : formatTranscript(entries);
  const numbered = formatted ? numberSegments(formatted) : '';
  const stats = { ...transcriptStats(entries), segmentCount: formatted ? countSegments(formatted) : 0 };
  return { entries, formatted, numbered, stats };
}

/** Text trimmed, entries without text or a start time dropped, the speaker named, in time order (stable). */
function entriesFromPages(pages: readonly string[], names: Readonly<Record<string, string>>): MeetTranscriptEntry[] {
  const out: MeetTranscriptEntry[] = [];
  for (const page of pages) {
    const items = (JSON.parse(page) as { transcriptEntries?: unknown } | null)?.transcriptEntries;
    if (!Array.isArray(items)) continue;
    for (const item of items as MeetEntry[]) {
      const text = typeof item?.text === 'string' ? item.text.trim() : '';
      const startedAt = typeof item?.startTime === 'string' ? Date.parse(item.startTime) : NaN;
      if (!text || Number.isNaN(startedAt)) continue;
      const participant = typeof item.participant === 'string' ? item.participant : '';
      out.push({
        user: Object.prototype.hasOwnProperty.call(names, participant) ? names[participant]! : UNKNOWN_SPEAKER,
        text,
        timestamp: startedAt / 1000,
        participant_identity: participant,
      });
    }
  }
  return out.sort((a, b) => a.timestamp - b.timestamp);
}

/** Consecutive entries of one speaker within CONSOLIDATION_GAP_SECONDS, merged. */
function consolidate(entries: readonly MeetTranscriptEntry[]): MeetTranscriptEntry[] {
  if (entries.length === 0) return [];
  const out: MeetTranscriptEntry[] = [];
  let current = { ...entries[0]! };
  for (const entry of entries.slice(1)) {
    if (entry.user === current.user && entry.timestamp - current.timestamp <= CONSOLIDATION_GAP_SECONDS) {
      current.text = `${current.text} ${entry.text}`.trim();
    } else {
      out.push(current);
      current = { ...entry };
    }
  }
  out.push(current);
  return out;
}

function formatTimestamp(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  const two = (n: number) => String(n).padStart(2, '0');
  return hours > 0 ? `${two(hours)}:${two(minutes)}:${two(secs)}` : `${two(minutes)}:${two(secs)}`;
}

/** `[mm:ss] Speaker: text` lines. */
function formatTranscript(entries: readonly MeetTranscriptEntry[]): string {
  const consolidated = consolidate(entries);
  const first = consolidated[0]!.timestamp;
  return consolidated.map((e) => `[${formatTimestamp(e.timestamp - first)}] ${e.user || 'Unknown'}: ${e.text}\n`).join('');
}

/** `[timestamp, speaker, text]` of a transcript line, as the backend's `parseTranscriptLine`. */
function parseLine(line: string): [timestamp: string, speaker: string, text: string] | null {
  const stamp = TIMESTAMP_RE.exec(line);
  if (!stamp) return null;
  const rest = line.slice(stamp[0].length).trimStart();
  const colon = rest.indexOf(':', 1);
  if (colon < 0) return null;
  return [stamp[1]!, rest.slice(0, colon), rest.slice(colon + 1).trimStart()];
}

/** Each transcript line prefixed by its segment number: `[n] [mm:ss] Speaker: text`. */
function numberSegments(formatted: string): string {
  let n = 0;
  return formatted
    .split('\n')
    .map((raw) => {
      const parsed = parseLine(raw.trimEnd());
      if (!parsed) return raw;
      n += 1;
      const [timestamp, speaker, text] = parsed;
      return `[${n}] [${timestamp}] ${speaker}: ${text}`;
    })
    .join('\n');
}

/** How many lines `numberSegments` numbers: the segment numbers a citation may name. */
function countSegments(formatted: string): number {
  return formatted.split('\n').filter((raw) => parseLine(raw.trimEnd()) !== null).length;
}

/** Counts only: nothing here says what was said or by whom. */
function transcriptStats(entries: readonly MeetTranscriptEntry[]): Omit<MeetTranscriptStats, 'segmentCount'> {
  const times = entries.map((e) => e.timestamp);
  const first = times.length ? times.reduce((a, b) => Math.min(a, b)) : null;
  const last = times.length ? times.reduce((a, b) => Math.max(a, b)) : null;
  const speakers = new Set(entries.map((e) => e.user).filter(Boolean));
  return {
    entryCount: entries.length,
    speakerCount: speakers.size,
    charCount: entries.reduce((sum, e) => sum + [...e.text].length, 0),
    durationSeconds: first !== null && last !== null ? Math.round((last - first) * 1000) / 1000 : 0,
    firstTimestamp: first,
    lastTimestamp: last,
  };
}
