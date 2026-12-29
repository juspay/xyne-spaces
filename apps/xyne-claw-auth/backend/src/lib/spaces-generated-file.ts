import { spacesBot, type BotFile } from "../surfaces/spaces/client.js";
import type { BotRef } from "./spaces-bot.js";

/**
 * Upload a generated markdown document as a thread attachment.
 *
 * FILE ONLY — deliberately no `flow` parameter. `/files/filesUpload`
 * (filesController.uploadFiles) does not read a flow field, so a card passed
 * here is silently dropped and no Approve/Decline buttons ever render. Post
 * approval cards separately via `/chat/postMessage` with `flow: <FlowDefinition>`.
 */
export async function postGeneratedMarkdownFile(args: {
  channelId: string;
  conversationId: string;
  workspaceId?: string | null;
  userId: string;
  bot: BotRef;
  filename: string;
  /** Text body, or raw bytes when `mimeType` says the payload is binary. */
  markdown: string | Uint8Array;
  mimeType?: string;
  /** Additional files to attach to the SAME message (Spaces' filesUpload takes
   *  repeated `files` parts). Used by /experiment findings, which ships the
   *  proof zip AND the readable .md side by side — the zip is the archive, the
   *  markdown is what people actually open in the thread. */
  extraFiles?: Array<{ filename: string; content: string | Uint8Array; mimeType?: string }>;
  summary: string;
  /** The run whose markers `markdown` may hold. */
  runId?: string | null;
}): Promise<void> {
  const file = (name: string, content: string | Uint8Array, mimeType: string): BotFile =>
    typeof content === "string" ? { name, mimeType, text: content } : { name, mimeType, dataB64: Buffer.from(content).toString("base64") };
  await spacesBot("files/filesUpload", {
    body: {
      channelId: args.channelId,
      conversationId: args.conversationId,
      userId: args.userId,
      ...(args.workspaceId ? { workspaceId: args.workspaceId } : {}),
      markdownText: args.summary,
      metadata: { contentFormat: "markdown" },
    },
    files: [
      file(args.filename, args.markdown, args.mimeType ?? "text/markdown"),
      ...(args.extraFiles ?? []).map((extra) => file(extra.filename, extra.content, extra.mimeType ?? "text/markdown")),
    ],
    runId: args.runId,
  }, args.bot);
}
