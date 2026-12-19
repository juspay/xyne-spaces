/**
 * Pure helpers for Ozonetel call-recording transcripts.
 *
 * Kept free of DB / network imports so they can be unit-tested directly and
 * shared by the API (controller), the worker (processor) and the email service.
 */

export type TelephonyTranscriptionStatus = 'queued' | 'processing' | 'done' | 'failed';

/** Stored under the `transcription` key of the call email's (sealed) JSON body; read back as the `callState` fact. */
export interface TelephonyTranscriptionState {
  status: TelephonyTranscriptionStatus;
  error?: string;
  attachmentId?: string;
  /** AI summary (Markdown) generated from the transcript once it is done. */
  summary?: string;
  updatedAt: string;
}

/** `metadata.type` on the transcript attachment. Must NOT be 'transcript' /
 * 'identified_transcript' / 'recording': attachmentController routes those to
 * the transcription bucket; this file lives in the default attachment bucket. */
export const CALL_TRANSCRIPT_ATTACHMENT_TYPE = 'call_transcript';

/**
 * The shared call-summary prompt expects a numbered transcript ("[N] text") so it
 * can cite segments. Ozonetel transcripts are plain paragraphs, so number them by
 * sentence; the citation tokens are stripped again by `cleanCallSummary`.
 */
export function numberTranscriptForSummary(text: string): string {
  const sentences = text
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?])\s+(?=\S)/)
    .map(s => s.trim())
    .filter(Boolean);
  return sentences.map((sentence, index) => `[${index + 1}] ${sentence}`).join('\n');
}

/** Strip the citation tokens and host marker the shared prompt emits; the desk UI has no anchors for them. */
export function cleanCallSummary(markdown: string): string {
  return markdown
    .replace(/\[clf-\d+\]/g, '')
    .replace(/\s*\{HOST\}/g, '')
    .replace(/[ \t]+$/gm, '')
    .trim();
}

/** Minimal attachment shape needed to recognise a transcript (Prisma row or Zero row). */
export interface AttachmentLike {
  id: string;
  metadata?: unknown;
  isDeleted?: boolean | null;
}

export function isCallTranscriptAttachment(attachment: AttachmentLike): boolean {
  const meta = attachment.metadata;
  if (!meta || typeof meta !== 'object') return false;
  return (meta as { type?: unknown }).type === CALL_TRANSCRIPT_ATTACHMENT_TYPE;
}

export function findCallTranscriptAttachment<T extends AttachmentLike>(attachments: T[]): T | undefined {
  return attachments.find(a => a.isDeleted !== true && isCallTranscriptAttachment(a));
}

/** The subset of the call email payload the transcript header uses. */
export interface CallTranscriptHeaderSource {
  from?: string;
  agent?: string;
  callType?: string;
  campaignName?: string;
  startTime?: string;
  endTime?: string;
  duration?: string;
  ucid?: string;
  monitorUcid?: string;
}

export interface CallTranscriptResult {
  text: string;
  provider: string;
}

function pad(label: string): string {
  return `${label}:`.padEnd(16, ' ');
}

/** Plain-text transcript file: a short header of call facts, then the text. */
export function formatCallTranscript(source: CallTranscriptHeaderSource, result: CallTranscriptResult): string {
  const lines: string[] = ['Call transcript', '==============='];
  const push = (label: string, value?: string | null): void => {
    const v = value?.trim();
    if (v) lines.push(`${pad(label)}${v}`);
  };
  push('Caller', source.from);
  push('Agent', source.agent);
  push('Call type', source.callType);
  push('Campaign', source.campaignName);
  push('Started', source.startTime);
  push('Ended', source.endTime);
  push('Duration', source.duration);
  push('UCID', source.ucid);
  push('Monitor UCID', source.monitorUcid);
  push('Transcribed by', result.provider);
  lines.push('---------------', '');
  lines.push(result.text.trim(), '');
  return lines.join('\n');
}

const TRANSCRIPT_SEPARATOR = '---------------';

/** Inverse of `formatCallTranscript`: the spoken text without the header block. */
export function extractTranscriptBody(fileContent: string): string {
  const index = fileContent.indexOf(`\n${TRANSCRIPT_SEPARATOR}\n`);
  return (index === -1 ? fileContent : fileContent.slice(index + TRANSCRIPT_SEPARATOR.length + 2)).trim();
}

/** `call-transcript-<ucid|monitorUcid|emailId>-<yyyymmdd>.txt` */
export function buildCallTranscriptFilename(source: CallTranscriptHeaderSource, emailId: string, now: Date = new Date()): string {
  const rawId = source.ucid?.trim() || source.monitorUcid?.trim() || emailId;
  const safeId = rawId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || emailId;
  const yyyymmdd = now.toISOString().slice(0, 10).replace(/-/g, '');
  return `call-transcript-${safeId}-${yyyymmdd}.txt`;
}
