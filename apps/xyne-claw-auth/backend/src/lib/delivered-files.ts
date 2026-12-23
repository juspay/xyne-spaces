/**
 * Files a run delivered that are too large to travel in its answer. The data plane keeps them, and
 * the answer names them: `{ fileName, mimeType, data: "", size, file: { runId, ref } }`. A post to
 * Spaces passes the name on and the data plane uploads the file itself (surfaces/spaces/client.ts).
 * Everywhere else claw-auth asks for the bytes here.
 */

import { z } from "zod";
import { createLogger } from "../logger.js";
import { dataPlaneRunFor, fileBytes } from "./data-plane.js";
import { errMsg } from "./errors.js";

const log = createLogger("delivered-files");

/** What claw-auth holds in memory of one answer's files. Spaces' uploads don't count. */
export const MAX_OPENED_BYTES = 35 * 1024 * 1024;
/** Of the files in a result posted as JSON to a Spaces callback, whose body may be 10 MB. */
export const MAX_CALLBACK_BYTES = 7 * 1024 * 1024;

/** The bytes of the files that came whole. */
export const inlineBytes = (attachments: readonly { data?: string | undefined }[]): number =>
  attachments.reduce((sum, a) => sum + Math.ceil(((a.data?.length ?? 0) * 3) / 4), 0);

export const DeliveredFile = z.strictObject({ runId: z.string().min(1).max(200), ref: z.string().min(1).max(64) });
export type DeliveredFile = z.infer<typeof DeliveredFile>;

export interface RunAttachment {
  fileName: string;
  mimeType: string;
  /** Base64; "" when `file` names it. */
  data: string;
  size?: number | undefined;
  file?: DeliveredFile | undefined;
}

const Named = z.looseObject({ fileName: z.string(), mimeType: z.string(), size: z.number().int().nonnegative(), file: DeliveredFile });
const WithAttachments = z.looseObject({ attachments: z.array(z.unknown()) });

/** Whether an opened attachment is only a file's name. */
export const namesFile = (attachment: unknown): boolean => !!attachment && typeof attachment === "object" && "file" in attachment;

/** The file's bytes; throws when it is over `max` or can't be read. */
export async function openFile(attachment: { size?: number | undefined; file: DeliveredFile }, max = MAX_OPENED_BYTES): Promise<Buffer> {
  const size = attachment.size ?? 0;
  if (size > max) throw new Error(`file is ${size} bytes, over ${max}`);
  const bytes = await fileBytes(attachment.file, max);
  if (bytes.length !== size) throw new Error(`file came with ${bytes.length} of ${size} bytes`);
  return bytes;
}

/** `attachments` with the bytes of the files they name, up to `max` in all, and the names of those left out. */
export async function openFiles<A extends RunAttachment>(attachments: readonly A[] | undefined, max = MAX_OPENED_BYTES): Promise<{ attachments: A[]; left: string[] }> {
  const out: A[] = [];
  const left: string[] = [];
  let room = Math.max(0, max - inlineBytes(attachments ?? []));
  for (const attachment of attachments ?? []) {
    const { file, ...rest } = attachment;
    if (!file) {
      out.push(attachment);
      continue;
    }
    try {
      const bytes = await openFile({ size: attachment.size, file }, room);
      room -= bytes.length;
      out.push({ ...rest, data: bytes.toString("base64") } as unknown as A);
    } catch (err) {
      log.warn(`[delivered-files] not opened run=${file.runId}: ${errMsg(err)}`);
      left.push(attachment.fileName);
    }
  }
  return { attachments: out, left };
}

/** What the person is told about files left out; "" with none. */
const leftOutNote = (left: readonly string[]): string =>
  left.length > 0 ? `_Couldn't attach ${left.join(", ")}: too large to send here, or not available._` : "";

const withNote = (text: string, note: string): string => [text, note].filter((t) => t.trim()).join("\n\n");

/** `payload` with only the files that are `sessionId`'s run's own. */
export async function ownFiles<T>(sessionId: string | undefined, payload: T): Promise<T> {
  const parsed = WithAttachments.safeParse(payload);
  if (!parsed.success || !parsed.data.attachments.some(namesFile)) return payload;
  const runId = sessionId ? await dataPlaneRunFor(sessionId) : null;
  const attachments = parsed.data.attachments.filter((a) => {
    if (!namesFile(a)) return true;
    const named = Named.safeParse(a);
    const own = named.success && !!runId && named.data.file.runId === runId;
    if (!own) log.warn(`[delivered-files] session=${sessionId ?? "?"}: a file that is not its run's was dropped`);
    return own;
  });
  return { ...parsed.data, attachments } as T;
}

const Answer = z.looseObject({ attachments: z.array(z.unknown()), result: z.string().optional().catch(undefined), parts: z.array(z.unknown()).optional().catch(undefined) });

/** `payload` with `note` at the end of its text; as is with none. */
export function noteFiles<T>(payload: T, note: string): T {
  const parsed = Answer.safeParse(payload);
  if (!note || !parsed.success) return payload;
  return {
    ...parsed.data,
    result: withNote(parsed.data.result ?? "", note),
    ...(parsed.data.parts ? { parts: [...parsed.data.parts, { type: "text", id: "files-left-out", text: note }] } : {}),
  } as T;
}

/** An answer (ownFiles' output) with its files opened, up to `max` in all; the ones left out are named in its text. */
export async function answerWithFiles<T>(payload: T, max = MAX_OPENED_BYTES): Promise<T> {
  const parsed = Answer.safeParse(payload);
  if (!parsed.success || !parsed.data.attachments.some(namesFile)) return payload;
  const { attachments, left } = await openFiles(parsed.data.attachments as RunAttachment[], max);
  return noteFiles({ ...parsed.data, attachments } as T, leftOutNote(left));
}
