// A note Ask AI saved from a chat becomes one brain source: what the person told it, and what it found
// outside the brain. Ask AI's model writes it; the person approves each one before it is saved.

import { createHash } from "node:crypto";

export interface ChatNote {
  /** What the note is about, in a few words. */
  title: string;
  /** The facts, in markdown, each saying where it came from. */
  body: string;
  /** ISO time it was saved. */
  savedAt: string;
}

/** The longest note body taken. */
export const CHAT_NOTE_MAX_CHARS = 20_000;
/** The longest note title taken. */
export const CHAT_NOTE_TITLE_MAX = 200;

/** Why a note can't be saved, or null when it can. */
export function chatNoteProblem(note: Pick<ChatNote, "title" | "body">): string | null {
  const title = note.title.trim();
  if (!title) return "the note needs a title";
  if ([...title].length > CHAT_NOTE_TITLE_MAX || /[\r\n]/.test(title)) return `the title must be one line of at most ${CHAT_NOTE_TITLE_MAX} characters`;
  if (!note.body.trim()) return "the note is empty";
  if (note.body.length > CHAT_NOTE_MAX_CHARS) return `the note is longer than ${CHAT_NOTE_MAX_CHARS} characters`;
  return null;
}

/** The source text of one note. */
export function buildChatNoteSource(note: ChatNote): { title: string; text: string } {
  const title = note.title.trim();
  const lines = [
    `# ${title}`,
    "",
    `Saved from an Ask AI chat on ${note.savedAt.slice(0, 10)} ${note.savedAt.slice(11, 16)} UTC, with the person's approval.`,
    "",
    note.body.trim(),
    "",
  ];
  return { title, text: lines.join("\n").replace(/\n{3,}/g, "\n\n") };
}

/**
 * The file name of a note's source: `<date> chat-<code>.md`, the code from its title and body, so the same
 * note saved twice is one file. No title: file names are stored readable, a note's title is not.
 */
export function chatNoteFileName(note: ChatNote): string {
  const code = createHash("sha256").update(`${note.title.trim()}\n${note.body.trim()}`).digest("hex").slice(0, 8);
  return `${note.savedAt.slice(0, 10)} chat-${code}.md`;
}
