/** A finished run's result, as the runtime saved it (claw-results/<idempotencyKey>.json). */

/** Its text (stored form) and tools, without cards or files. */
export interface SavedResult {
  sessionId?: string;
  completedAt?: string;
  result?: string;
  toolsUsed?: string[];
}

/** The runtime offers a result again for 5 minutes: its own copy comes first, as only that has the cards and files. */
export const OWN_DELIVERY_MS = 6 * 60_000;

/**
 * xyne-claw writes it the moment a run finishes, BEFORE the result callback, which a deploy/SIGTERM can
 * drop: it is the deploy-survivable source of truth for "this finished". Null when there is none; throws
 * when the storage can't say.
 */
export async function readSavedResult(idempotencyKey: string): Promise<SavedResult | null> {
  const { gcsService } = await import("../services/storageService.js");
  const path = `claw-results/${idempotencyKey}.json`;
  if (!(await gcsService.has(path))) return null;
  const text = (await gcsService.getFileBuffer(path)).toString("utf8");
  try {
    const saved = JSON.parse(text) as SavedResult & { status?: string };
    return saved.status === "completed" ? saved : null;
  } catch {
    return null;
  }
}

/** The callback body of run `row` with its saved result. */
export const savedResultBody = (row: { sessionId: string; userId: string; conversationId: string | null; agentSlug: string }, saved: SavedResult) => ({
  sessionId: row.sessionId,
  userId: row.userId,
  conversationId: row.conversationId,
  agentSlug: row.agentSlug,
  status: "completed",
  result: saved.result ?? "",
  toolsUsed: saved.toolsUsed ?? [],
  // The thread may be another run's by now (routes/webhook.ts handleRunResult).
  lateDelivery: true,
});
