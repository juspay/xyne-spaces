import { test } from "node:test";
import assert from "node:assert/strict";
import { BRAIN_FOLDERS, CHAT_NOTE_MAX_CHARS, buildChatNoteSource, chatNoteFileName, chatNoteProblem } from "../dist/index.js";

const note = { title: "Checkout retries", body: "- Asha owns the retry change (said by the person).", savedAt: "2026-12-23T09:15:00.000Z" };

test("chat notes: a source with a heading, when it was saved, and the body", () => {
  const { title, text } = buildChatNoteSource(note);
  assert.equal(title, "Checkout retries");
  assert.equal(text, "# Checkout retries\n\nSaved from an Ask AI chat on 2026-12-23 09:15 UTC, with the person's approval.\n\n- Asha owns the retry change (said by the person).\n");
});

test("chat notes: the file name has the date and a code, never the title", () => {
  const name = chatNoteFileName(note);
  assert.match(name, /^2026-12-23 chat-[0-9a-f]{8}\.md$/);
  assert.ok(!name.includes("Checkout"));
  assert.equal(chatNoteFileName({ ...note, savedAt: "2026-12-23T18:00:00.000Z" }), name, "the same note the same day is one file");
  assert.notEqual(chatNoteFileName({ ...note, body: "- something else" }), name);
});

test("chat notes: refused when empty, too long, or the title isn't one short line", () => {
  assert.equal(chatNoteProblem(note), null);
  assert.ok(chatNoteProblem({ ...note, title: " " }));
  assert.ok(chatNoteProblem({ ...note, title: "two\nlines" }));
  assert.ok(chatNoteProblem({ ...note, title: "x".repeat(201) }));
  assert.ok(chatNoteProblem({ ...note, body: "  " }));
  assert.ok(chatNoteProblem({ ...note, body: "x".repeat(CHAT_NOTE_MAX_CHARS + 1) }));
});

test("chat notes: the brain has a sources/chats folder", () => {
  assert.ok(BRAIN_FOLDERS.some((folder) => folder.path === "sources/chats"));
});
