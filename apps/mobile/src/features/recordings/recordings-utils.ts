import type { QueryResultType } from '@rocicorp/zero';

import {
  findIndexByTimeSeconds,
  parseTranscript,
  parseTranscriptTimestamp,
  type TranscriptLine,
} from '@/src/features/call-detail/utils/call-detail-format';
import { stripMarkdownForPreview } from '@/src/features/chat/v3/model/text/markdownPreview';
import { isRecord } from '@/src/features/conversation/model/json-record';
import type { queries } from '@/src/zero/queries';

export type RecordingRow = QueryResultType<typeof queries.userRecordings>[number];

/** How many recordings the list and the detail screen sync. */
export const RECORDINGS_LIMIT = 100;

/** How long a finished recording ran; null while it is still going. */
export const durationOf = (row: Pick<RecordingRow, 'startedAt' | 'endedAt'>): number | null =>
  row.endedAt == null ? null : row.endedAt - row.startedAt;

export type RecordingsView = 'all' | 'personal' | 'threads';

/** How far the summary has got. A recording from before the status existed is ready. */
export type SummaryState = 'pending' | 'failed' | 'ready';

/** The thread a recording was taken in (a thread's Take notes); null for a personal one. */
export type RecordingThread = { channelId: string; conversationId: string };

const stringField = (record: Record<string, unknown> | null, key: string): string | null => {
  const value = record?.[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
};

/**
 * Where a recording was taken. A thread's Take notes puts the thread on the
 * call's metadata: its conversation at once, its channel inside `intent` until
 * the recording goes live, then beside the conversation.
 */
export const recordingThreadOf = (
  metadata: unknown,
  channelId: string | null = null,
): RecordingThread | null => {
  const record = isRecord(metadata) ? metadata : null;
  const rawIntent = record?.['intent'];
  const intent = isRecord(rawIntent) ? rawIntent : null;
  const conversationId = stringField(record, 'conversationId');
  const threadChannelId =
    stringField(record, 'channelId') ?? stringField(intent, 'channelId') ?? channelId;
  return threadChannelId && conversationId ? { channelId: threadChannelId, conversationId } : null;
};

export const threadOfRow = (
  row: Pick<RecordingRow, 'metadata' | 'channelId'>,
): RecordingThread | null => recordingThreadOf(row.metadata, row.channelId ?? null);

export const summaryStateOf = (metadata: unknown): SummaryState => {
  const status = isRecord(metadata) ? metadata['detailedSummaryStatus'] : undefined;
  return status === 'pending' || status === 'failed' ? status : 'ready';
};

export const recordingsIn = (
  rows: readonly RecordingRow[],
  view: RecordingsView,
): RecordingRow[] =>
  view === 'all'
    ? [...rows]
    : rows.filter(row => (threadOfRow(row) !== null) === (view === 'threads'));

/** "6 min", "1 h 16 min"; under a minute reads as one. Empty while it has no end. */
export const lengthLabel = (durationMs: number | null): string => {
  if (durationMs === null || durationMs < 0) return '';
  const minutes = Math.max(1, Math.round(durationMs / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest > 0 ? `${Math.floor(minutes / 60)} h ${rest} min` : `${Math.floor(minutes / 60)} h`;
};

/** The summary's opening words for a card: its headings left out, its markdown stripped. */
export const summaryPreview = (markdown: string): string =>
  stripMarkdownForPreview(
    markdown
      .split('\n')
      .filter(line => !/^\s{0,3}#{1,6}\s/.test(line))
      .join('\n'),
  )
    .replace(/\s*\n+\s*/g, ' ')
    .trim();

/** A transcript line, "[MM:SS] Speaker: text", with where it starts in the audio. */
export type SpokenLine = TranscriptLine & { key: string; seconds: number | null };

export const spokenLinesOf = (transcript: string): SpokenLine[] =>
  parseTranscript(transcript).map((line, index) => ({
    ...line,
    key: String(index),
    seconds: line.timestamp ? parseTranscriptTimestamp(line.timestamp) : null,
  }));

export const speakerCount = (lines: readonly SpokenLine[]): number =>
  new Set(lines.flatMap(line => (line.speaker ? [line.speaker] : []))).size;

/** The line being played at `positionMs`: the last one started by then. */
export const lineAt = (lines: readonly SpokenLine[], positionMs: number): number =>
  findIndexByTimeSeconds(lines, positionMs / 1000);
