/**
 * Saving what a chat taught about the person's work into their second brain:
 *
 *   spaces-brain-add-chat-note   a note of new facts from this chat, kept as a source of their brain
 *
 * It writes, so the person approves each note on a card before it runs (it is not in the Spaces
 * connector's readTools). The note waits in their brain's inbox; their next Build all builds pages from
 * it. Only the run itself can read the chat, so the note is written here, by the model that saw it.
 */
import { buildChatNoteSource, chatNoteFileName, chatNoteProblem } from "@xyne/brain-core";
import { errMsg } from "../errors.js";
import { brainFetch, fileText } from "./brain-tools.js";
import type { ToolDef } from "./xyne-spaces-tools.js";

type ToolResult = Awaited<ReturnType<ToolDef["handler"]>>;
const ok = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const err = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

export const spacesBrainAddChatNote: ToolDef = {
  name: "spaces-brain-add-chat-note",
  description: [
    "Save a note of what this chat taught about the user's work to their second brain. Their next Build all turns it into brain pages.",
    "Call it once your answer is done, when the chat has facts their brain doesn't have yet:",
    "- what the user told you: a decision, who owns something, a status, a date, a commitment, a correction;",
    "- what you found outside their brain (messages, tickets, calls, other tools) that bears on their work.",
    "Leave out what came from their brain (spaces-brain-* results): it is there already. Leave out guesses, small talk and questions nobody answered. When nothing is new, don't call it.",
    "The user sees the note on a card and approves or declines it before anything is saved, so write it for them to read.",
    "Don't ask whether to save it, and don't offer to: call it. The card is where the user says yes or no.",
  ].join("\n"),
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string", description: "What the note is about, in a few words (one line)." },
      note: {
        type: "string",
        description:
          "The facts in markdown, one per line. Name people in full, give dates as YYYY-MM-DD, and say where each fact came from: \"the user said\", or the ticket, message, call or tool it was found in.",
      },
    },
    required: ["title", "note"],
  },
  userOnly: true,
  async handler(args) {
    const title = typeof args["title"] === "string" ? args["title"].trim() : "";
    const body = typeof args["note"] === "string" ? args["note"] : "";
    const problem = chatNoteProblem({ title, body });
    if (problem) return err(`spaces-brain-add-chat-note: ${problem}.`);
    const note = { title, body, savedAt: new Date().toISOString() };
    try {
      const saved = await brainFetch<{ sourceId: string; created: boolean }>("/source/chat", {
        fileName: chatNoteFileName(note),
        file: fileText(buildChatNoteSource(note).text),
      });
      return ok(
        saved.created
          ? `Saved to the user's brain (source ${saved.sourceId}). Their next Build all adds it to their pages.`
          : `This note is already in the user's brain (source ${saved.sourceId}).`,
      );
    } catch (e) {
      return err(`Could not save the note to the user's brain: ${errMsg(e)}`);
    }
  },
};

export const brainChatTools: readonly ToolDef[] = [spacesBrainAddChatNote];
