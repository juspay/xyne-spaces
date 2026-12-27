/** The durable record of a finished run (storage.ts gcsUploadResultMarker), read by the run it belongs to. */
import { isSafeObjectKey } from "./safe-id.js";
import { gcsDownloadResultMarker } from "./storage.js";

export interface MarkerRun {
  userId?: string | null | undefined;
  conversationId?: string | null | undefined;
  agentSlug?: string | null | undefined;
}

export interface ResultMarker extends MarkerRun {
  /** The run's session, which its answer was sealed in. */
  sessionId?: string;
  status?: string;
  result?: string;
  toolsUsed?: string[];
  /** The answer is one text, also when it reads like JSON (an automation's step gets it as a text). */
  answerIsText?: boolean;
}

const RUN_FIELDS = ["userId", "conversationId", "agentSlug"] as const;

/** The fields that say whose marker it is: null for one the run doesn't have. */
export function markerRun({ userId, conversationId, agentSlug }: MarkerRun): MarkerRun {
  return { userId: userId ?? null, conversationId: conversationId ?? null, agentSlug: agentSlug ?? null };
}

/** The marker under `key`, when it is this run's. One written before markers named their run has no such fields, and counts. */
export async function finishedResult(key: string, run: MarkerRun): Promise<ResultMarker | null> {
  const buf = isSafeObjectKey(key) ? await gcsDownloadResultMarker(key) : null;
  if (!buf) return null;
  const marker = JSON.parse(buf.toString("utf8")) as ResultMarker;
  return RUN_FIELDS.every((field) => marker[field] === undefined || (marker[field] ?? "") === (run[field] ?? "").trim()) ? marker : null;
}
