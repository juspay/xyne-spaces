/** Which files of a session are from before its last /clear (storage.ts gcsSessionClearedAt). */
import { SEALED_SESSION_EXT } from "./sealed-session.js";

/** Clocks differ a little: a file without a time in its name, changed this shortly before the clear, counts as from after it. */
const CLOCK_SKEW_MS = 2_000;

/** When a transcript was created, from its name (sealed-session.ts newTranscriptPath); undefined for another file. */
export function transcriptCreatedAt(file: string): number | undefined {
  const at = /(?:^|\/)(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z_[^/]+$/.exec(file);
  return at && file.endsWith(SEALED_SESSION_EXT) ? Date.parse(`${at[1]}T${at[2]}:${at[3]}:${at[4]}.${at[5]}Z`) : undefined;
}

/** Whether a transcript was created after `since`. */
export function createdSince(transcript: string, since: number): boolean {
  return (transcriptCreatedAt(transcript) ?? 0) > since;
}

/**
 * Whether a session's file is from before `clearedAt` (0: never cleared). A transcript is as old as
 * its creation: a late write or upload of it makes it no newer. Its name is always later than the clear
 * it follows (sealed-session.ts newTranscriptPath) and a clear later than the transcripts it ends
 * (session-store.ts deleteSession), whatever the pods' clocks say. Another file goes by its last change.
 */
export function fromBeforeClear(file: string, changedAt: number, clearedAt: number): boolean {
  const createdAt = transcriptCreatedAt(file);
  return createdAt === undefined ? changedAt < clearedAt - CLOCK_SKEW_MS : createdAt <= clearedAt;
}

/** The files that are still the session's. None when it had transcripts of its own (not its subagents', in folders below) and all of them were cleared. */
export function keptAfterClear<T extends { path: string; updatedMs: number }>(files: T[], clearedAt: number): T[] {
  const kept = files.filter((f) => !fromBeforeClear(f.path, f.updatedMs, clearedAt));
  const hasTranscript = (some: T[]) => some.some((f) => !f.path.includes("/") && transcriptCreatedAt(f.path) !== undefined);
  return hasTranscript(files) && !hasTranscript(kept) ? [] : kept;
}
