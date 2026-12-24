// A call becomes one brain source: summary first (it finds related pages better than opening small
// talk), then the transcript. Ported from apps/second-brain/src/connectors/calls.ts (the pure parts).

import { createHash } from "node:crypto";

export interface CallPart {
  callId: string;
  title: string;
  /** ISO time the call started. */
  startedAt: string;
  minutes: number;
  createdByName: string;
  /** The call's AI summary (markdown), or "". */
  summary: string;
  /** "[mm:ss] Name: text" lines, or "". */
  transcript: string;
}

export interface CallSource {
  title: string;
  text: string;
  speakers: string[];
}

const TURN = /^\[\d{1,2}:\d{2}(?::\d{2})?\] ([^:\n]{2,60}): /gm;

/** The summary without its title, with its section headings as bold labels under the call's heading. */
function summaryBody(summary: string): string {
  return summary
    .replace(/^#\s+.+\n+/, "")
    .replace(/^#{1,6}\s+(.+?):?\s*$/gm, "**$1:**")
    .trim();
}

/** People named in a summary's Participants list. */
function summaryParticipants(summary: string): string[] {
  const block = /#+\s*Participants:?\s*\n([\s\S]*?)(\n#|$)/i.exec(summary)?.[1] ?? "";
  return [...block.matchAll(/^\s*[-*]\s+(.+?)\s*$/gm)].map((m) => m[1]!);
}

function speakersOf(transcript: string): string[] {
  // The host is tagged "Venkatesan S {HOST}"; the tag isn't part of the name.
  return [...new Set([...transcript.matchAll(TURN)].map((m) => m[1]!.replace(/\s*\{[^}]*\}\s*$/, "").trim()))];
}

/** One spelling per person ("ANURAG DWIVEDI" and "Anurag Dwivedi" are one), without Xyne's own bots. */
function uniqueNames(names: string[]): string[] {
  const byKey = new Map<string, string>();
  for (const n of names) {
    const key = n.toLowerCase();
    if (/^xyne\b/.test(key)) continue;
    const seen = byKey.get(key);
    if (!seen || (seen === seen.toUpperCase() && n !== n.toUpperCase())) byKey.set(key, n);
  }
  return [...byKey.values()];
}

const fmt = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

/** The title a call's source gets: the call's title, else the summary's heading, else who started it and when. */
export function callTitle(part: CallPart): string {
  const fromSummary = /^#\s+(.+)$/m.exec(part.summary)?.[1]?.trim() ?? "";
  return part.title.trim() || fromSummary || `Call started by ${part.createdByName || "someone"} on ${part.startedAt.slice(0, 10)}`;
}

/** The source text of one call. `where` names its channel or DM, e.g. "#xyne-spaces". */
export function buildCallSource(part: CallPart, where: string): CallSource {
  const title = callTitle(part);
  const speakers = uniqueNames([...speakersOf(part.transcript), ...summaryParticipants(part.summary)]);
  const lines = [
    `# ${title}`,
    "",
    `${where ? `${where} · ` : ""}call started ${fmt(part.startedAt)} by ${part.createdByName || "unknown"}${part.minutes ? ` · ${part.minutes} min` : ""}`,
    ...(speakers.length ? [`Speakers: ${speakers.join(", ")}`] : []),
    "",
  ];
  if (part.summary) lines.push("## Summary", summaryBody(part.summary), "");
  if (part.transcript) lines.push("## Transcript (speech-to-text, may mishear words and names)", part.transcript, "");
  else lines.push("_No transcript for this call._", "");
  return { title, text: lines.join("\n").replace(/\n{3,}/g, "\n\n"), speakers };
}

/**
 * The file name of a call's source in the brain: `<date> call-<code>.md`, the code from the call's id, so
 * each call has its own. No title: file names are stored readable, a call's title is not (it is the
 * file's heading, encrypted with it).
 */
export function callSourceFileName(part: CallPart): string {
  const code = createHash("sha256").update(part.callId).digest("hex").slice(0, 8);
  return `${part.startedAt.slice(0, 10)} call-${code}.md`;
}
